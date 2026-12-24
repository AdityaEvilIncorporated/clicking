-- T-128 · patient 0026: two substances signed as the same medicine ("amoxicillin" and
-- "amoxicillin trihydrate").
--
-- 1. The pharmacist's sheet can name, for a substance, the main substance it is the same medicine
--    as, with a source, and say whether their strengths count the same way. Nothing is worked out
--    from the names.
-- 2. A main substance never points to another one, so a group is always one main name and the names
--    that point to it. A sheet that would break this is refused as a whole.
-- 3. app.drug_unchecked() knows that a fact signed for one name holds for the others.
-- The checks themselves are in packages/safety.

ALTER TABLE salt_reviews
  ADD COLUMN same_as        text REFERENCES salts (name),
  ADD COLUMN same_as_source text,
  -- true = a mg of this substance counts as a mg of same_as towards the daily limit.
  ADD COLUMN same_strength  boolean,
  ADD CONSTRAINT salt_reviews_same_as_other CHECK (same_as <> salt),
  ADD CONSTRAINT salt_reviews_same_as_source CHECK (same_as IS NULL OR btrim(coalesce(same_as_source, '')) <> ''),
  ADD CONSTRAINT salt_reviews_same_strength CHECK ((same_as IS NULL) = (same_strength IS NULL));

ALTER TABLE salts
  ADD COLUMN same_as       text REFERENCES salts (name),
  ADD COLUMN same_strength boolean,
  ADD CONSTRAINT salts_same_as_other CHECK (same_as <> name),
  -- No signature, no fact: also for the made-up sample.
  ADD CONSTRAINT salts_same_as_signed CHECK (same_as IS NULL OR review_id IS NOT NULL),
  ADD CONSTRAINT salts_same_strength CHECK ((same_as IS NULL) = (same_strength IS NULL));
CREATE INDEX salts_same_as_idx ON salts (same_as) WHERE same_as IS NOT NULL;

-- ───────────── What nobody has confirmed ─────────────

-- As in 0024, but the allergy group counts as known when it was signed for any name of the medicine,
-- and the dose when a name whose strengths count the same way has it. The legal schedule stays per
-- substance.
CREATE OR REPLACE FUNCTION app.drug_unchecked(p_ingredients jsonb, p_source text) RETURNS text[]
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
      SELECT coalesce(bool_or(m.allergy_reviewed OR m.source = 'sample'), false) AS allergy,
             -- A limit is no use when the strength is unknown. Without a limit, "none" must be signed.
             coalesce(CASE WHEN bool_or(m.max_daily_mg IS NOT NULL) FILTER (WHERE m.adds_up)
                           THEN jsonb_typeof(i -> 'strength_mg') = 'number'
                           ELSE bool_or(m.dose_reviewed) FILTER (WHERE m.adds_up) END, false) AS dose,
             s.schedule IS NOT NULL AS schedule
        FROM (
          SELECT x.*,
                 (CASE WHEN x.same_strength THEN x.same_as ELSE x.name END)
                 = (CASE WHEN s.same_strength THEN s.same_as ELSE s.name END) AS adds_up
            FROM public.salts x
           WHERE x.name = coalesce(s.same_as, s.name) OR x.same_as = coalesce(s.same_as, s.name)
        ) AS m
    ) AS known
$$;

-- ───────────── Saving the pharmacist's sheet ─────────────

-- Everything but 'sign' is unchanged from 0024 and keeps its function under a new name. Its own
-- 'sign' branch is never reached any more: app.run_drug_command() below sends that action here.
ALTER FUNCTION app.run_drug_command(jsonb) RENAME TO run_drug_list_command;
REVOKE ALL ON FUNCTION app.run_drug_list_command(jsonb) FROM PUBLIC;

CREATE FUNCTION app.sign_salts(v jsonb) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_rows jsonb := v -> 'rows';
  v_bad text[];
  v_n integer;
BEGIN
  SELECT array_agg(DISTINCT n.name) INTO v_bad
    FROM jsonb_array_elements(v_rows) AS r CROSS JOIN LATERAL (VALUES (r ->> 'salt'), (r ->> 'same_as')) AS n(name)
   WHERE n.name IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.salts s WHERE s.name = n.name);
  IF v_bad IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'UNKNOWN_SUBSTANCE', 'names', v_bad[1:20]);
  END IF;

  -- As it would be after this sheet: a main substance must not point to another one.
  WITH after_sheet AS (
    SELECT s.name, CASE WHEN r.row IS NULL THEN s.same_as ELSE r.row ->> 'same_as' END AS same_as
      FROM public.salts s
      LEFT JOIN jsonb_array_elements(v_rows) AS r(row) ON r.row ->> 'salt' = s.name
  )
  SELECT array_agg(DISTINCT main.name) INTO v_bad
    FROM after_sheet x JOIN after_sheet main ON main.name = x.same_as
   WHERE main.same_as IS NOT NULL;
  IF v_bad IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_A_MAIN_SUBSTANCE', 'names', v_bad[1:20]);
  END IF;

  WITH signed AS (
    INSERT INTO public.salt_reviews
      (salt, schedule, schedule_source, allergy_groups, allergy_words, allergy_source,
       dose_reviewed, max_daily_mg, dose_source, same_as, same_as_source, same_strength,
       pharmacist_name, pharmacist_reg_no, signed_on, recorded_by)
    SELECT r ->> 'salt', r ->> 'schedule', r ->> 'schedule_source',
           CASE WHEN jsonb_typeof(r -> 'allergy_groups') = 'array'
                THEN ARRAY(SELECT jsonb_array_elements_text(r -> 'allergy_groups')) END,
           ARRAY(SELECT jsonb_array_elements_text(r -> 'allergy_words')), r ->> 'allergy_source',
           (r ->> 'dose_reviewed')::boolean, (r ->> 'max_daily_mg')::numeric, r ->> 'dose_source',
           r ->> 'same_as', r ->> 'same_as_source', (r ->> 'same_strength')::boolean,
           v ->> 'pharmacist_name', v ->> 'pharmacist_reg_no', (v ->> 'signed_on')::date, (v ->> 'actor')::uuid
      FROM jsonb_array_elements(v_rows) AS r
    RETURNING *
  )
  UPDATE public.salts s
     SET review_id = n.id, schedule = n.schedule,
         drug_classes = coalesce(n.allergy_groups, '{}'), allergy_reviewed = n.allergy_groups IS NOT NULL,
         max_daily_mg = n.max_daily_mg, dose_reviewed = n.dose_reviewed,
         same_as = n.same_as, same_strength = n.same_strength,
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
  PERFORM app.apply_salt_facts(ARRAY(SELECT r ->> 'salt' FROM jsonb_array_elements(v_rows) AS r));
  RETURN jsonb_build_object('ok', true, 'signed', v_n);
END
$$;

-- Granted as in 0024: no app role, only app.apply_drug_command() and the migration owner.
CREATE FUNCTION app.run_drug_command(v jsonb) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN v ->> 'action' = 'sign' THEN app.sign_salts(v) ELSE app.run_drug_list_command(v) END
$$;

-- ───────────── The pharmacist's sheet ─────────────

-- As in 0024, with the three new columns.
DROP FUNCTION app.drug_review_sheet(integer);
CREATE FUNCTION app.drug_review_sheet(p_brands integer)
RETURNS TABLE (salt text, brands bigint, examples text[], schedule text, schedule_source text,
               allergy_groups text[], allergy_words text[], allergy_source text, dose_reviewed boolean,
               max_daily_mg numeric, dose_source text, same_as text, same_as_source text,
               same_strength boolean, pharmacist_name text, signed_on date)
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
         r.allergy_source, r.dose_reviewed, r.max_daily_mg, r.dose_source, r.same_as, r.same_as_source,
         r.same_strength, r.pharmacist_name, r.signed_on
    FROM per_salt p JOIN public.salts s ON s.name = p.salt
    LEFT JOIN public.salt_reviews r ON r.id = s.review_id
   ORDER BY p.place, p.salt
$$;

ALTER FUNCTION app.sign_salts(jsonb) OWNER TO clinic_security;
ALTER FUNCTION app.run_drug_command(jsonb) OWNER TO clinic_security;
ALTER FUNCTION app.drug_review_sheet(integer) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.sign_salts(jsonb), app.run_drug_command(jsonb), app.drug_review_sheet(integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drug_review_sheet(integer) TO clinic_app;
DO $$
BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION app.run_drug_list_command(jsonb) FROM %I', current_user);
  EXECUTE format('GRANT EXECUTE ON FUNCTION app.run_drug_command(jsonb) TO %I', current_user);
END
$$;
