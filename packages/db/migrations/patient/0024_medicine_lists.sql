-- T-057 · patient 0024: whole medicine lists (CDCI), pharmacist-signed facts, and a search that
-- stays fast with 100,000 brands.
--
-- 1. A list is uploaded into drug_list_rows, compared with what is live, and only then activated.
--    The list before it is kept, so a Super Admin can go back. Rows in drugs_master are never
--    deleted: a brand that is no longer listed keeps its id (listed = false), so a doctor's own
--    list and saved prescriptions are untouched.
-- 2. CDCI has no legal schedule, allergy group or highest daily dose. Those come only from
--    salt_reviews, which a registered pharmacist signed. A CHECK on salts refuses such a value
--    without a signature. app.drug_unchecked() names what nobody has confirmed for a medicine.
-- 3. clinic_app still can't write global rows. Changes go through app.apply_drug_command(), which
--    takes a command signed by the API (same key and method as the mirror refresh, 0007).

-- ───────────── Brands ─────────────

ALTER TABLE drugs_master
  -- The list's own code for the brand. It keeps a brand's id when the list renames it.
  ADD COLUMN cdci_code text CHECK (btrim(cdci_code) <> ''),
  -- The name on the pack, when brand_name also carries a strength or form to tell brands apart
  -- ("Dolo" for "Dolo 500 mg"). NULL = same as brand_name.
  ADD COLUMN product_name text CHECK (product_name ~ '[A-Za-z0-9]'),
  -- false = in an earlier list, not in the one that is live.
  ADD COLUMN listed boolean NOT NULL DEFAULT true,
  -- The spoken name without digits: 'Dolo 650' → 'dolo'. The matcher's exact stage reads it.
  ADD COLUMN base_key text GENERATED ALWAYS AS
    (regexp_replace(app.drug_key(coalesce(product_name, brand_name)), '[0-9]+', '', 'g')) STORED,
  ADD CONSTRAINT drugs_master_cdci_global CHECK (clinic_id IS NULL OR (cdci_code IS NULL AND listed));

-- The phonetic key follows the spoken name too, not "Dolo 500 mg".
ALTER TABLE drugs_master DROP COLUMN brand_phonetic;
ALTER TABLE drugs_master
  ADD COLUMN brand_phonetic text
    GENERATED ALWAYS AS (app.drug_phonetic(coalesce(product_name, brand_name))) STORED;

-- Postgres can't use these two under the row-level policies, so no search ever did (measured in
-- T-057). They made loading a full list several times slower.
DROP INDEX drugs_master_brand_trgm_idx, drugs_master_salt_trgm_idx;
CREATE INDEX drugs_master_brand_phonetic_idx ON drugs_master (brand_phonetic);
CREATE INDEX drugs_master_base_key_idx ON drugs_master (base_key);
CREATE UNIQUE INDEX drugs_master_cdci_code_key ON drugs_master (cdci_code);
CREATE INDEX alias_phonetics_alias_key_trgm_idx ON alias_phonetics USING gin (alias_key gin_trgm_ops);

-- ───────────── The two row-level rules, worked out once per query ─────────────
-- Same conditions as 0003, word for word. Only the three functions are wrapped in (SELECT ...): they
-- read the session, never the row, so Postgres can ask them once instead of once per brand. With
-- 100,000 brands a full read went from about 5 seconds to well under one.

ALTER POLICY app_read ON drugs_master USING (
  (clinic_id IS NULL AND (SELECT app.current_user_id()) IS NOT NULL) OR clinic_id = (SELECT app.current_clinic_id())
);
ALTER POLICY app_write ON drugs_master
  USING ((clinic_id IS NOT NULL AND clinic_id = (SELECT app.current_clinic_id())) OR (clinic_id IS NULL AND (SELECT app.is_super_admin())))
  WITH CHECK (
    (clinic_id IS NOT NULL AND clinic_id = (SELECT app.current_clinic_id()) AND source = 'custom')
    OR (clinic_id IS NULL AND (SELECT app.is_super_admin()))
  );

-- ───────────── Pharmacist-signed facts, one row per substance and signature ─────────────

CREATE TABLE salt_reviews (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salt               text NOT NULL REFERENCES salts (name),
  -- NULL = the pharmacist left it open, so the doctor is told it is not checked.
  schedule           text CHECK (schedule IN ('OTC', 'H', 'H1', 'X')),
  schedule_source    text,
  -- NULL = open. '{}' = signed as "no allergy group".
  allergy_groups     text[],
  -- Words a patient record may use for these groups ('penicillin').
  allergy_words      text[] NOT NULL DEFAULT '{}',
  allergy_source     text,
  -- Open unless dose_reviewed. dose_reviewed with no number = signed as "no daily limit".
  dose_reviewed      boolean NOT NULL,
  max_daily_mg       numeric CHECK (max_daily_mg > 0),
  dose_source        text,
  pharmacist_name    text NOT NULL CHECK (btrim(pharmacist_name) <> ''),
  pharmacist_reg_no  text NOT NULL CHECK (btrim(pharmacist_reg_no) <> ''),
  signed_on          date NOT NULL,
  recorded_by        uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT salt_reviews_schedule_source CHECK (schedule IS NULL OR btrim(coalesce(schedule_source, '')) <> ''),
  CONSTRAINT salt_reviews_allergy_source CHECK (allergy_groups IS NULL OR btrim(coalesce(allergy_source, '')) <> ''),
  CONSTRAINT salt_reviews_dose_source CHECK (NOT dose_reviewed OR btrim(coalesce(dose_source, '')) <> ''),
  CONSTRAINT salt_reviews_dose CHECK (dose_reviewed OR max_daily_mg IS NULL)
);
CREATE INDEX salt_reviews_salt_idx ON salt_reviews (salt, created_at DESC);

ALTER TABLE salts
  ADD COLUMN review_id        uuid REFERENCES salt_reviews (id),
  ADD COLUMN schedule         text CHECK (schedule IN ('OTC', 'H', 'H1', 'X')),
  ADD COLUMN allergy_reviewed boolean NOT NULL DEFAULT false,
  ADD COLUMN dose_reviewed    boolean NOT NULL DEFAULT false;

-- No signature, no fact. Any value typed in before this migration without one is dropped (only
-- made-up sample rows exist today, and they keep theirs).
UPDATE salts SET drug_classes = '{}', max_daily_mg = NULL WHERE source <> 'sample';
ALTER TABLE salts ADD CONSTRAINT salts_facts_signed CHECK (
  source = 'sample' OR review_id IS NOT NULL
  OR (schedule IS NULL AND max_daily_mg IS NULL AND drug_classes = '{}'
      AND NOT allergy_reviewed AND NOT dose_reviewed)
);

-- ───────────── Uploaded lists ─────────────

CREATE TABLE drug_lists (
  id             uuid PRIMARY KEY,
  -- 'before' = a copy of what was live before the first upload, so going back always works.
  kind           text NOT NULL CHECK (kind IN ('cdci', 'before')),
  release        text NOT NULL CHECK (btrim(release) <> '' AND length(release) <= 60),
  -- loading → ready → active ⇄ previous → retired (rows removed)
  status         text NOT NULL CHECK (status IN ('loading', 'ready', 'active', 'previous', 'retired')),
  brand_count    integer NOT NULL CHECK (brand_count > 0),
  -- Lines of the file that could not be read safely and were left out.
  left_out_count integer NOT NULL DEFAULT 0 CHECK (left_out_count >= 0),
  uploaded_by    uuid,
  uploaded_at    timestamptz NOT NULL DEFAULT now(),
  activated_by   uuid,
  activated_at   timestamptz
);
CREATE UNIQUE INDEX drug_lists_one_active ON drug_lists (status) WHERE status = 'active';
CREATE UNIQUE INDEX drug_lists_one_previous ON drug_lists (status) WHERE status = 'previous';

CREATE TABLE drug_list_rows (
  list_id       uuid NOT NULL REFERENCES drug_lists (id) ON DELETE CASCADE,
  brand_name    text NOT NULL CHECK (btrim(brand_name) <> '' AND length(brand_name) <= 300),
  brand_key     text GENERATED ALWAYS AS (app.drug_key(brand_name)) STORED,
  product_name  text CHECK (product_name ~ '[A-Za-z0-9]'),
  cdci_code     text CHECK (btrim(cdci_code) <> ''),
  generic_salt  text NOT NULL CHECK (btrim(generic_salt) <> ''),
  strength      text,
  dosage_form   text,
  manufacturer  text,
  ingredients   jsonb NOT NULL CHECK (app.ingredients_valid(ingredients)),
  -- Only for kind 'before': facts those rows already carried.
  source        text NOT NULL DEFAULT 'cdci' CHECK (source IN ('cdci', 'snomed_ct_india', 'brand_csv')),
  schedule      text CHECK (schedule IN ('H', 'H1', 'X')),
  drug_classes  text[] NOT NULL DEFAULT '{}',
  CONSTRAINT drug_list_rows_no_facts CHECK (source <> 'cdci' OR (schedule IS NULL AND drug_classes = '{}')),
  CHECK (brand_key <> ''),
  PRIMARY KEY (list_id, brand_key)
);
CREATE UNIQUE INDEX drug_list_rows_code_key ON drug_list_rows (list_id, cdci_code);

-- The time of the last command, so a copied command can't be sent again.
CREATE TABLE app.drug_command_state (
  id       integer PRIMARY KEY CHECK (id = 1),
  last_at  timestamptz NOT NULL
);
INSERT INTO app.drug_command_state VALUES (1, '-infinity');
REVOKE ALL ON app.drug_command_state FROM PUBLIC;
GRANT SELECT, UPDATE ON app.drug_command_state TO clinic_security;

-- ───────────── RLS ─────────────

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['salt_reviews', 'drug_lists', 'drug_list_rows'] LOOP
    PERFORM app.force_rls(format('public.%I', t)::regclass);
    -- No patient or clinic data: any signed-in user may read, nobody writes directly.
    EXECUTE format('GRANT SELECT ON public.%I TO clinic_app', t);
    EXECUTE format(
      'CREATE POLICY app_read ON public.%I FOR SELECT TO clinic_app USING (app.current_user_id() IS NOT NULL)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['salt_reviews', 'drug_lists', 'drug_list_rows', 'salts', 'allergy_groups'] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO clinic_security', t);
    EXECUTE format(
      'CREATE POLICY security_all ON public.%I FOR ALL TO clinic_security USING (true) WITH CHECK (true)', t);
  END LOOP;
END
$$;
-- Signatures are only ever added.
REVOKE UPDATE, DELETE ON salt_reviews FROM clinic_security;
GRANT SELECT, INSERT, UPDATE ON drugs_master TO clinic_security;
CREATE POLICY security_all ON drugs_master FOR ALL TO clinic_security USING (true) WITH CHECK (true);
GRANT SELECT ON alias_phonetics, doctor_formulary TO clinic_security;
CREATE POLICY security_read ON alias_phonetics FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON doctor_formulary FOR SELECT TO clinic_security USING (true);
GRANT EXECUTE ON FUNCTION app.drug_key(text), app.drug_phonetic(text), app.ingredients_valid(jsonb)
  TO clinic_security;
GRANT EXECUTE ON FUNCTION app.current_user_id() TO clinic_security;

-- ───────────── What nobody has confirmed ─────────────

-- 'allergy', 'dose' and 'schedule', for the medicines where a check has nothing to work with.
-- A clinic's own brand and the made-up sample carry the schedule they were entered with.
CREATE FUNCTION app.drug_unchecked(p_ingredients jsonb, p_source text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT array_remove(ARRAY[
      CASE WHEN count(*) = 0 OR bool_or(NOT known.allergy) THEN 'allergy' END,
      CASE WHEN count(*) = 0 OR bool_or(NOT known.dose) THEN 'dose' END,
      CASE WHEN p_source NOT IN ('custom', 'brand_csv')
            AND (count(*) = 0 OR bool_or(NOT known.schedule)) THEN 'schedule' END
    ], NULL)
    FROM jsonb_array_elements(p_ingredients) AS i
    -- LIMIT 1: one index lookup per substance, never the whole table.
    LEFT JOIN LATERAL (SELECT * FROM public.salts x WHERE x.name = i ->> 'salt' LIMIT 1) AS s ON true
    CROSS JOIN LATERAL (
      SELECT coalesce(s.allergy_reviewed OR s.source = 'sample', false) AS allergy,
             -- A limit is no use when the strength is unknown.
             coalesce((s.max_daily_mg IS NOT NULL AND jsonb_typeof(i -> 'strength_mg') = 'number')
                      OR (s.dose_reviewed AND s.max_daily_mg IS NULL), false) AS dose,
             s.schedule IS NOT NULL AS schedule
    ) AS known
$$;
ALTER FUNCTION app.drug_unchecked(jsonb, text) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.drug_unchecked(jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drug_unchecked(jsonb, text) TO clinic_app;

-- ───────────── Search ─────────────

-- The brands worth scoring for a spoken or typed name: global ones and the current clinic's own.
-- SECURITY DEFINER because Postgres won't use a trigram index under a row-level policy, and
-- comparing 100,000 names one by one is too slow. It returns ids and scores only; matchDrug joins
-- them to drugs_master under the caller's own policies.
-- p_key: name without form and unit words. p_full: the whole text as a key.
CREATE FUNCTION app.drug_candidates(p_key text, p_full text)
RETURNS TABLE (drug_id uuid, sim real, exact boolean, phonetic boolean)
LANGUAGE sql STABLE SECURITY DEFINER ROWS 100
SET search_path = pg_catalog
AS $$
  WITH q AS MATERIALIZED (
    SELECT p_key AS key, p_full AS full_key,
           nullif(regexp_replace(p_key, '[0-9]+', '', 'g'), '') AS base,
           nullif(app.drug_phonetic(p_key), '') AS ph,
           app.current_clinic_id() AS clinic
     WHERE app.current_user_id() IS NOT NULL AND p_key <> ''
  ),
  found AS (
    (SELECT d.id, public.similarity(d.brand_key, q.key) AS sim, true AS exact, false AS phonetic
       FROM q JOIN public.drugs_master d ON d.brand_key IN (q.key, q.full_key)
      WHERE d.clinic_id IS NULL OR d.clinic_id = q.clinic)
    UNION ALL
    (SELECT d.id, public.similarity(d.brand_key, q.key), true, false
       FROM q JOIN public.drugs_master d ON d.base_key = q.base
      WHERE d.clinic_id IS NULL OR d.clinic_id = q.clinic
      ORDER BY d.listed DESC, 2 DESC, d.id LIMIT 100)
    UNION ALL
    (SELECT d.id, public.similarity(d.brand_key, q.key), false, d.brand_phonetic = q.ph
       FROM q JOIN public.drugs_master d ON d.brand_key OPERATOR(public.%) q.key
      WHERE (d.clinic_id IS NULL OR d.clinic_id = q.clinic) AND d.listed
      ORDER BY 2 DESC, d.id LIMIT 60)
    UNION ALL
    (SELECT d.id, public.similarity(d.brand_key, q.key), false, true
       FROM q JOIN public.drugs_master d ON d.brand_phonetic = q.ph
      WHERE (d.clinic_id IS NULL OR d.clinic_id = q.clinic) AND d.listed
      ORDER BY 2 DESC, d.id LIMIT 60)
    UNION ALL
    (SELECT a.drug_id, public.similarity(a.alias_key, q.key), a.alias_key IN (q.key, q.base),
            coalesce(a.dmetaphone = q.ph, false)
       FROM q JOIN public.alias_phonetics a ON a.alias_key IN (q.key, q.base)
                                            OR a.alias_key OPERATOR(public.%) q.key
                                            OR a.dmetaphone = q.ph
      ORDER BY 3 DESC, 2 DESC, a.id LIMIT 60)
  )
  SELECT f.id, max(f.sim), bool_or(f.exact), bool_or(coalesce(f.phonetic, false)) FROM found f GROUP BY f.id
$$;
ALTER FUNCTION app.drug_candidates(text, text) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.drug_candidates(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drug_candidates(text, text) TO clinic_app;

-- ───────────── Comparing a list with what is live ─────────────

-- Every row of a list with the live brand it stands for: the same code, else the same name.
CREATE FUNCTION app.drug_list_match(p_list uuid)
RETURNS TABLE (brand_key text, drug_id uuid)
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT r.brand_key, coalesce(c.id, k.id)
    FROM public.drug_list_rows r
    LEFT JOIN public.drugs_master c ON c.cdci_code = r.cdci_code
    LEFT JOIN public.drugs_master k
           ON c.id IS NULL AND k.clinic_id IS NULL AND k.brand_key = r.brand_key
          -- not when that brand's own code is elsewhere in this list
          AND NOT EXISTS (SELECT 1 FROM public.drug_list_rows o
                           WHERE o.list_id = p_list AND o.cdci_code = k.cdci_code)
   WHERE r.list_id = p_list
$$;

-- What activating a list would do. change: 'added' (also a brand coming back), 'changed',
-- 'removed'. At most p_limit examples of each, with the full count on every row.
CREATE FUNCTION app.drug_list_changes(p_list uuid, p_limit integer)
RETURNS TABLE (change text, total bigint, brand_name text, before_text text, after_text text)
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  WITH m AS MATERIALIZED (SELECT * FROM app.drug_list_match(p_list)),
  diff AS (
    SELECT CASE WHEN d.id IS NULL OR NOT d.listed THEN 'added' ELSE 'changed' END AS change,
           r.brand_name,
           CASE WHEN d.listed THEN concat_ws(', ', d.brand_name, d.generic_salt, d.strength, d.dosage_form, d.manufacturer) END AS before_text,
           concat_ws(', ', r.brand_name, r.generic_salt, r.strength, r.dosage_form, r.manufacturer) AS after_text
      FROM m
      JOIN public.drug_list_rows r ON r.list_id = p_list AND r.brand_key = m.brand_key
      LEFT JOIN public.drugs_master d ON d.id = m.drug_id
     WHERE d.id IS NULL OR NOT d.listed
        OR (d.brand_name, d.generic_salt, d.strength, d.dosage_form, d.manufacturer, d.ingredients)
           IS DISTINCT FROM
           (r.brand_name, r.generic_salt, r.strength, r.dosage_form, r.manufacturer, r.ingredients)
    UNION ALL
    SELECT 'removed', d.brand_name,
           concat_ws(', ', d.brand_name, d.generic_salt, d.strength, d.dosage_form, d.manufacturer), NULL
      FROM public.drugs_master d
     WHERE d.clinic_id IS NULL AND d.listed AND NOT EXISTS (SELECT 1 FROM m WHERE m.drug_id = d.id)
  ),
  numbered AS (
    SELECT diff.*, count(*) OVER (PARTITION BY diff.change) AS total,
           row_number() OVER (PARTITION BY diff.change ORDER BY diff.brand_name) AS n
      FROM diff
  )
  SELECT n.change, n.total, n.brand_name, n.before_text, n.after_text
    FROM numbered n WHERE n.n <= p_limit ORDER BY n.change, n.n
$$;
REVOKE ALL ON FUNCTION app.drug_list_match(uuid), app.drug_list_changes(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drug_list_match(uuid), app.drug_list_changes(uuid, integer)
  TO clinic_app, clinic_security;

-- ───────────── Signed facts → brands ─────────────

-- Copies the signed facts to the brands that contain the substances. The strictest schedule of a
-- combination counts. p_salts NULL = every signed substance. A clinic's own brand keeps what the
-- doctor entered and gains the signed allergy groups.
CREATE FUNCTION app.apply_salt_facts(p_salts text[]) RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $$
  WITH facts AS (
    SELECT d.id,
           (ARRAY['H', 'H1', 'X'])[max(array_position(ARRAY['H', 'H1', 'X'], s.schedule))] AS schedule,
           coalesce(array_agg(DISTINCT c.name ORDER BY c.name) FILTER (WHERE c.name IS NOT NULL), '{}') AS classes
      FROM public.drugs_master d
      CROSS JOIN LATERAL jsonb_array_elements(d.ingredients) AS i
      JOIN public.salts s ON s.name = i ->> 'salt'
      LEFT JOIN LATERAL unnest(s.drug_classes) AS c(name) ON true
     WHERE d.source IN ('cdci', 'custom')
     GROUP BY d.id
    HAVING bool_or(CASE WHEN p_salts IS NULL THEN s.review_id IS NOT NULL ELSE s.name = ANY (p_salts) END)
  ),
  wanted AS (
    SELECT d.id,
           CASE WHEN d.source = 'cdci' THEN f.schedule ELSE d.schedule END AS schedule,
           CASE WHEN d.source = 'cdci' THEN f.classes
                ELSE ARRAY(SELECT DISTINCT c FROM unnest(d.drug_classes || f.classes) AS c ORDER BY c) END AS classes
      FROM facts f JOIN public.drugs_master d ON d.id = f.id
  )
  UPDATE public.drugs_master d
     SET schedule = w.schedule, drug_classes = w.classes, updated_at = now()
    FROM wanted w
   WHERE d.id = w.id AND (d.schedule IS DISTINCT FROM w.schedule OR d.drug_classes <> w.classes)
$$;

-- ───────────── Commands ─────────────

-- Runs one command. Granted to no app role: the API uses app.apply_drug_command() below, and the
-- migration owner (tools/drug-import) calls this directly for a clinic's own database.
CREATE FUNCTION app.run_drug_command(v jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_list uuid := (v ->> 'list_id')::uuid;
  v_actor uuid := (v ->> 'actor')::uuid;
  v_row public.drug_lists;
  v_active uuid;
  v_n integer;
  v_missing text[];
BEGIN
  IF v ->> 'action' = 'start' THEN
    -- One upload at a time: an unfinished one is replaced.
    DELETE FROM public.drug_lists WHERE status IN ('loading', 'ready');
    INSERT INTO public.drug_lists (id, kind, release, status, brand_count, left_out_count, uploaded_by)
    VALUES (v_list, 'cdci', v ->> 'release', 'loading', (v ->> 'brand_count')::integer,
            (v ->> 'left_out_count')::integer, v_actor);
    RETURN jsonb_build_object('ok', true);
  END IF;

  IF v ->> 'action' = 'sign' THEN
    SELECT array_agg(r ->> 'salt') INTO v_missing FROM jsonb_array_elements(v -> 'rows') AS r
     WHERE NOT EXISTS (SELECT 1 FROM public.salts s WHERE s.name = r ->> 'salt');
    IF v_missing IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'UNKNOWN_SUBSTANCE', 'names', v_missing[1:20]);
    END IF;
    WITH signed AS (
      INSERT INTO public.salt_reviews
        (salt, schedule, schedule_source, allergy_groups, allergy_words, allergy_source,
         dose_reviewed, max_daily_mg, dose_source, pharmacist_name, pharmacist_reg_no, signed_on, recorded_by)
      SELECT r ->> 'salt', r ->> 'schedule', r ->> 'schedule_source',
             CASE WHEN jsonb_typeof(r -> 'allergy_groups') = 'array'
                  THEN ARRAY(SELECT jsonb_array_elements_text(r -> 'allergy_groups')) END,
             ARRAY(SELECT jsonb_array_elements_text(r -> 'allergy_words')), r ->> 'allergy_source',
             (r ->> 'dose_reviewed')::boolean, (r ->> 'max_daily_mg')::numeric, r ->> 'dose_source',
             v ->> 'pharmacist_name', v ->> 'pharmacist_reg_no', (v ->> 'signed_on')::date, v_actor
        FROM jsonb_array_elements(v -> 'rows') AS r
      RETURNING *
    )
    UPDATE public.salts s
       SET review_id = n.id, schedule = n.schedule,
           drug_classes = coalesce(n.allergy_groups, '{}'), allergy_reviewed = n.allergy_groups IS NOT NULL,
           max_daily_mg = n.max_daily_mg, dose_reviewed = n.dose_reviewed,
           source = 'cdci', updated_at = now()
      FROM signed n WHERE n.salt = s.name;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    -- The allergy words are rebuilt from the signatures that count now.
    DELETE FROM public.allergy_groups WHERE source = 'curated';
    INSERT INTO public.allergy_groups (allergen, covers, source)
    SELECT w, array_agg(DISTINCT g ORDER BY g), 'curated'
      FROM public.salts s JOIN public.salt_reviews r ON r.id = s.review_id
           CROSS JOIN LATERAL unnest(r.allergy_words) AS w
           CROSS JOIN LATERAL unnest(r.allergy_groups) AS g
     GROUP BY w
    ON CONFLICT (allergen) DO UPDATE
      SET covers = excluded.covers, source = 'curated', updated_at = now();
    PERFORM app.apply_salt_facts(ARRAY(SELECT r ->> 'salt' FROM jsonb_array_elements(v -> 'rows') AS r));
    RETURN jsonb_build_object('ok', true, 'signed', v_n);
  END IF;

  SELECT * INTO v_row FROM public.drug_lists WHERE id = v_list FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;

  CASE v ->> 'action'
  WHEN 'rows' THEN
    IF v_row.status <> 'loading' THEN
      RETURN jsonb_build_object('ok', false, 'code', 'WRONG_STATE');
    END IF;
    INSERT INTO public.drug_list_rows
      (list_id, brand_name, product_name, cdci_code, generic_salt, strength, dosage_form, manufacturer, ingredients)
    SELECT v_list, r ->> 'brand_name', r ->> 'product_name', r ->> 'cdci_code', r ->> 'generic_salt',
           r ->> 'strength', r ->> 'dosage_form', r ->> 'manufacturer', r -> 'ingredients'
      FROM jsonb_array_elements(v -> 'rows') AS r;
    RETURN jsonb_build_object('ok', true);

  WHEN 'ready' THEN
    SELECT count(*) INTO v_n FROM public.drug_list_rows WHERE list_id = v_list;
    IF v_row.status <> 'loading' OR v_n <> v_row.brand_count THEN
      RETURN jsonb_build_object('ok', false, 'code', 'INCOMPLETE');
    END IF;
    UPDATE public.drug_lists SET status = 'ready' WHERE id = v_list;
    RETURN jsonb_build_object('ok', true);

  WHEN 'discard' THEN
    IF v_row.status NOT IN ('loading', 'ready') THEN
      RETURN jsonb_build_object('ok', false, 'code', 'WRONG_STATE');
    END IF;
    DELETE FROM public.drug_lists WHERE id = v_list;
    RETURN jsonb_build_object('ok', true);

  WHEN 'activate' THEN
    IF v_row.status NOT IN ('ready', 'previous') THEN
      RETURN jsonb_build_object('ok', false, 'code', 'WRONG_STATE');
    END IF;
    SELECT id INTO v_active FROM public.drug_lists WHERE status = 'active';
    IF v_active IS DISTINCT FROM (v ->> 'expected_active')::uuid THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CHANGED_MEANWHILE');
    END IF;

    -- The first upload: keep a copy of what is live now.
    IF v_active IS NULL AND EXISTS (SELECT 1 FROM public.drugs_master WHERE clinic_id IS NULL AND listed) THEN
      v_active := gen_random_uuid();
      INSERT INTO public.drug_lists (id, kind, release, status, brand_count, activated_at)
      SELECT v_active, 'before', 'Before the first list', 'active', count(*), now()
        FROM public.drugs_master WHERE clinic_id IS NULL AND listed;
      INSERT INTO public.drug_list_rows
        (list_id, brand_name, product_name, cdci_code, generic_salt, strength, dosage_form,
         manufacturer, ingredients, source, schedule, drug_classes)
      SELECT v_active, brand_name, product_name, cdci_code, generic_salt, strength, dosage_form,
             manufacturer, ingredients, source,
             CASE WHEN source <> 'cdci' THEN schedule END,
             CASE WHEN source <> 'cdci' THEN drug_classes ELSE '{}' END
        FROM public.drugs_master WHERE clinic_id IS NULL AND listed;
    END IF;

    -- Every substance of the list is known by name. The name is its identity: a renamed one has
    -- no signature, so it says "not checked" until the pharmacist signs it again.
    INSERT INTO public.salts (name, source)
    SELECT DISTINCT i ->> 'salt', 'cdci'
      FROM public.drug_list_rows r CROSS JOIN LATERAL jsonb_array_elements(r.ingredients) AS i
     WHERE r.list_id = v_list AND r.source = 'cdci'
    ON CONFLICT (name) DO NOTHING;
    -- Made-up sample facts end when a real list goes live. Going back does not restore them.
    IF v_row.kind = 'cdci' THEN
      UPDATE public.salts SET source = 'cdci', drug_classes = '{}', max_daily_mg = NULL, updated_at = now()
       WHERE source = 'sample';
      DELETE FROM public.allergy_groups WHERE source = 'sample';
    END IF;

    CREATE TEMP TABLE drug_match ON COMMIT DROP AS SELECT * FROM app.drug_list_match(v_list);
    CREATE UNIQUE INDEX ON pg_temp.drug_match (brand_key);
    CREATE INDEX ON pg_temp.drug_match (drug_id);
    ANALYZE pg_temp.drug_match;

    UPDATE public.drugs_master d SET listed = false, updated_at = now()
     WHERE d.clinic_id IS NULL AND d.listed
       AND NOT EXISTS (SELECT 1 FROM pg_temp.drug_match m WHERE m.drug_id = d.id);
    -- A name that now belongs to another brand is freed first (two brands may have swapped names).
    UPDATE public.drugs_master d SET brand_name = d.brand_name || ' (earlier entry ' || d.id || ')'
      FROM pg_temp.drug_match m
     WHERE d.clinic_id IS NULL AND d.brand_key = m.brand_key AND d.id IS DISTINCT FROM m.drug_id;

    UPDATE public.drugs_master d
       SET brand_name = r.brand_name, product_name = r.product_name, cdci_code = r.cdci_code,
           generic_salt = r.generic_salt, strength = r.strength, dosage_form = r.dosage_form,
           manufacturer = r.manufacturer, ingredients = r.ingredients, source = r.source,
           schedule = r.schedule, drug_classes = r.drug_classes, listed = true, updated_at = now()
      FROM pg_temp.drug_match m
      JOIN public.drug_list_rows r ON r.list_id = v_list AND r.brand_key = m.brand_key
     WHERE d.id = m.drug_id
       AND (NOT d.listed
            OR (d.brand_name, d.product_name, d.cdci_code, d.generic_salt, d.strength, d.dosage_form,
                d.manufacturer, d.ingredients, d.source)
               IS DISTINCT FROM
               (r.brand_name, r.product_name, r.cdci_code, r.generic_salt, r.strength, r.dosage_form,
                r.manufacturer, r.ingredients, r.source));
    INSERT INTO public.drugs_master
      (brand_name, product_name, cdci_code, generic_salt, strength, dosage_form, manufacturer,
       ingredients, source, schedule, drug_classes)
    SELECT r.brand_name, r.product_name, r.cdci_code, r.generic_salt, r.strength, r.dosage_form,
           r.manufacturer, r.ingredients, r.source, r.schedule, r.drug_classes
      FROM pg_temp.drug_match m
      JOIN public.drug_list_rows r ON r.list_id = v_list AND r.brand_key = m.brand_key
     WHERE m.drug_id IS NULL;
    DROP TABLE pg_temp.drug_match;
    PERFORM app.apply_salt_facts(NULL);

    -- Only the list that was live stays available to go back to.
    DELETE FROM public.drug_list_rows r USING public.drug_lists l
     WHERE l.id = r.list_id AND l.status = 'previous' AND l.id <> v_list;
    UPDATE public.drug_lists SET status = 'retired' WHERE status = 'previous' AND id <> v_list;
    UPDATE public.drug_lists SET status = 'retired' WHERE id = v_list;
    UPDATE public.drug_lists SET status = 'previous' WHERE id = v_active;
    UPDATE public.drug_lists SET status = 'active', activated_by = v_actor, activated_at = now()
     WHERE id = v_list;
    RETURN jsonb_build_object('ok', true);
  ELSE
    RAISE EXCEPTION 'unknown drug command' USING ERRCODE = 'invalid_parameter_value';
  END CASE;
END
$$;

-- The API's way in: refuses a command that the API did not sign, or that was used before.
CREATE FUNCTION app.apply_drug_command(p_payload text, p_signature text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_key bytea;
  v jsonb;
BEGIN
  SELECT k.key INTO v_key FROM app.mirror_key k WHERE k.id = 1;
  -- 'drug-command:' keeps these signatures apart from the mirror's, which use the same key.
  IF v_key IS NULL OR p_payload IS NULL OR p_signature IS NULL OR p_signature !~ '^[0-9a-f]{64}$'
     OR app.hmac_sha256(convert_to('drug-command:' || p_payload, 'UTF8'), v_key)
        <> decode(p_signature, 'hex') THEN
    RAISE EXCEPTION 'drug command signature is invalid' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v := p_payload::jsonb;
  UPDATE app.drug_command_state SET last_at = (v ->> 'issued_at')::timestamptz
   WHERE id = 1 AND last_at < (v ->> 'issued_at')::timestamptz;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CHANGED_MEANWHILE');
  END IF;
  RETURN app.run_drug_command(v);
END
$$;

-- ───────────── The pharmacist's sheet ─────────────

-- The substances in the p_brands brands doctors use most, all clinics together: totals only, no
-- clinic, doctor or patient. Brands nobody used yet follow, one per composition, starting with
-- the compositions that most companies sell.
CREATE FUNCTION app.drug_review_sheet(p_brands integer)
RETURNS TABLE (salt text, brands bigint, examples text[], schedule text, schedule_source text,
               allergy_groups text[], allergy_words text[], allergy_source text, dose_reviewed boolean,
               max_daily_mg numeric, dose_source text, pharmacist_name text, signed_on date)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  WITH used AS (
    SELECT f.drug_id, sum(f.use_count) AS uses FROM public.doctor_formulary f GROUP BY f.drug_id
  ),
  ranked AS (
    SELECT d.brand_name, d.ingredients, coalesce(u.uses, 0) AS uses,
           count(*) OVER (PARTITION BY d.generic_salt) AS makers,
           row_number() OVER (PARTITION BY d.generic_salt ORDER BY coalesce(u.uses, 0) DESC, d.brand_name) AS n
      FROM public.drugs_master d LEFT JOIN used u ON u.drug_id = d.id
     WHERE d.clinic_id IS NULL AND d.listed AND app.current_user_id() IS NOT NULL
  ),
  top AS (
    SELECT r.*, row_number() OVER (ORDER BY r.uses DESC, r.n, r.makers DESC, r.brand_name) AS place
      FROM ranked r ORDER BY r.uses DESC, r.n, r.makers DESC, r.brand_name LIMIT p_brands
  ),
  per_salt AS (
    SELECT i ->> 'salt' AS salt, count(*) AS brands, min(t.place) AS place,
           (array_agg(t.brand_name ORDER BY t.place))[1:3] AS examples
      FROM top t CROSS JOIN LATERAL jsonb_array_elements(t.ingredients) AS i GROUP BY 1
  )
  SELECT p.salt, p.brands, p.examples, r.schedule, r.schedule_source, r.allergy_groups, r.allergy_words,
         r.allergy_source, r.dose_reviewed, r.max_daily_mg, r.dose_source, r.pharmacist_name, r.signed_on
    FROM per_salt p JOIN public.salts s ON s.name = p.salt
    LEFT JOIN public.salt_reviews r ON r.id = s.review_id
   ORDER BY p.place, p.salt
$$;

ALTER FUNCTION app.apply_salt_facts(text[]) OWNER TO clinic_security;
ALTER FUNCTION app.run_drug_command(jsonb) OWNER TO clinic_security;
ALTER FUNCTION app.apply_drug_command(text, text) OWNER TO clinic_security;
ALTER FUNCTION app.drug_review_sheet(integer) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.apply_salt_facts(text[]), app.run_drug_command(jsonb),
  app.apply_drug_command(text, text), app.drug_review_sheet(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_drug_command(text, text), app.drug_review_sheet(integer) TO clinic_app;
DO $$
BEGIN
  EXECUTE format('GRANT EXECUTE ON FUNCTION app.run_drug_command(jsonb) TO %I', current_user);
  -- 'activate' makes a temporary table. Our server takes that right away from PUBLIC
  -- (infra/server/setup.sh), so the function's owner needs its own.
  EXECUTE format('GRANT TEMPORARY ON DATABASE %I TO clinic_security', current_database());
END
$$;
