-- T-008 · patient 0005 (T-018: patient DB, unchanged except the mirror references): drug master pipeline (docs/05): salts, brand ingredients, matcher keys,
-- doctor_formulary, and the curated rule tables the deterministic safety checks read (D-015).
--
-- Global master rows (clinic_id NULL) come from the importer (tools/drug-import) run as the
-- migration owner. A clinic adds its own brands with source = 'custom' ("Add custom brand").
-- Committed data is SYNTHETIC SAMPLE data only; strengths and limits are test fixtures, not
-- clinical guidance. The real NRCeS/CDCI file and the pharmacist-reviewed brand CSV are loaded
-- later by the owner. Never scrape 1mg/PharmEasy (AGENTS A1.4).

-- ───────────── Matcher keys ─────────────

-- 'Pan-D 40' → 'pand40'. Lower case, letters and digits only.
CREATE FUNCTION app.drug_key(t text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog
AS $$ SELECT regexp_replace(lower(t), '[^a-z0-9]+', '', 'g') $$;

-- Double Metaphone of the key without digits: 'Augmentin 625 Duo' and 'og men tin' → 'AKMN'.
CREATE FUNCTION app.drug_phonetic(t text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog
AS $$ SELECT public.dmetaphone(regexp_replace(app.drug_key(t), '[0-9]+', '', 'g')) $$;

-- Ingredients: a JSON array of {"salt": "<lower-case name>", "strength_mg": <number > 0 | null>}.
CREATE FUNCTION app.ingredients_valid(j jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT jsonb_typeof(j) = 'array'
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(j) AS e(i)
        WHERE jsonb_typeof(i) <> 'object'
           OR coalesce(jsonb_typeof(i -> 'salt'), 'null') <> 'string'
           OR i ->> 'salt' <> lower(btrim(regexp_replace(i ->> 'salt', '\s+', ' ', 'g')))
           OR i ->> 'salt' = ''
           OR coalesce(jsonb_typeof(i -> 'strength_mg'), 'null') NOT IN ('number', 'null')
           OR (jsonb_typeof(i -> 'strength_mg') = 'number' AND (i ->> 'strength_mg')::numeric <= 0)
           OR EXISTS (SELECT 1 FROM jsonb_object_keys(i) AS k WHERE k NOT IN ('salt', 'strength_mg'))
     )
$$;

GRANT EXECUTE ON FUNCTION app.drug_key(text), app.drug_phonetic(text), app.ingredients_valid(jsonb)
  TO clinic_app;

-- ───────────── Salts (NRCeS CDCI-style generic master) ─────────────

CREATE TABLE salts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Normalised: lower case, single spaces ('clavulanic acid').
  name          text NOT NULL UNIQUE
                CHECK (name <> '' AND name = lower(btrim(regexp_replace(name, '\s+', ' ', 'g')))),
  cdci_code     text UNIQUE CHECK (btrim(cdci_code) <> ''),
  drug_classes  text[] NOT NULL DEFAULT '{}',
  -- Adult max mg/day from the curated, pharmacist-reviewed table (D-015). NULL = no check.
  max_daily_mg  numeric CHECK (max_daily_mg > 0),
  source        text NOT NULL CHECK (source IN ('cdci', 'snomed_ct_india', 'sample')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Allergen → the drug classes or salts it covers ('penicillin' → {penicillins}).
CREATE TABLE allergy_groups (
  allergen    text PRIMARY KEY
              CHECK (allergen <> '' AND allergen = lower(btrim(regexp_replace(allergen, '\s+', ' ', 'g')))),
  covers      text[] NOT NULL CHECK (cardinality(covers) > 0),
  source      text NOT NULL CHECK (source IN ('curated', 'sample')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Brands: ingredients, classes, matcher keys ─────────────

ALTER TABLE drugs_master
  ADD COLUMN ingredients jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT drugs_master_ingredients_valid CHECK (app.ingredients_valid(ingredients)),
  ADD COLUMN drug_classes text[] NOT NULL DEFAULT '{}',
  ADD COLUMN brand_key text GENERATED ALWAYS AS (app.drug_key(brand_name)) STORED,
  ADD COLUMN brand_phonetic text GENERATED ALWAYS AS (app.drug_phonetic(brand_name)) STORED,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT drugs_master_brand_key_present CHECK (brand_key <> '');

-- One row per brand per clinic (global rows share clinic_id NULL). The importer upserts on it.
CREATE UNIQUE INDEX drugs_master_clinic_brand_key ON drugs_master (clinic_id, brand_key) NULLS NOT DISTINCT;
CREATE INDEX drugs_master_brand_key_trgm_idx ON drugs_master USING gin (brand_key gin_trgm_ops);
CREATE INDEX drugs_master_brand_phonetic_idx ON drugs_master (brand_phonetic);

-- Known ASR mishearings ('pandi' → Pan-D). dmetaphone must be the alias's phonetic key, so the
-- phonetic stage can't be fed a wrong code.
ALTER TABLE alias_phonetics
  ADD COLUMN alias_key text GENERATED ALWAYS AS (app.drug_key(alias)) STORED,
  ADD CONSTRAINT alias_phonetics_dmetaphone_matches CHECK (dmetaphone = app.drug_phonetic(alias)),
  ADD CONSTRAINT alias_phonetics_alias_key_present CHECK (alias_key <> '');
CREATE INDEX alias_phonetics_alias_key_idx ON alias_phonetics (alias_key);

-- ───────────── Doctor's personal formulary (matcher stage 1) ─────────────

CREATE TABLE doctor_formulary (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  -- A user id from the control plane (no cross-DB foreign key); the policy below keeps it to
  -- the clinic's active member doctors.
  doctor_id     uuid NOT NULL,
  drug_id       uuid NOT NULL REFERENCES drugs_master (id) ON DELETE CASCADE,
  use_count     integer NOT NULL DEFAULT 0 CHECK (use_count >= 0),
  last_used_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, doctor_id, drug_id)
);
CREATE INDEX doctor_formulary_doctor_idx ON doctor_formulary (clinic_id, doctor_id, use_count DESC);

-- ───────────── RLS ─────────────

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['salts', 'allergy_groups', 'doctor_formulary'] LOOP
    PERFORM app.force_rls(format('public.%I', t)::regclass);
  END LOOP;
END
$$;

-- Global reference data: any signed-in user reads; the importer writes as the migration owner
-- (is_super_admin() is false in a patient DB, T-018).
GRANT SELECT, INSERT, UPDATE, DELETE ON salts, allergy_groups TO clinic_app;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['salts', 'allergy_groups'] LOOP
    EXECUTE format(
      'CREATE POLICY app_read ON public.%I FOR SELECT TO clinic_app USING (app.current_user_id() IS NOT NULL)', t);
    EXECUTE format(
      'CREATE POLICY app_write ON public.%I FOR ALL TO clinic_app '
      'USING (app.is_super_admin()) WITH CHECK (app.is_super_admin())', t);
  END LOOP;
END
$$;

-- The current clinic's active members (from the mirror), for write checks. clinic_app can't read
-- clinic_members_cache directly.
CREATE FUNCTION app.current_clinic_members() RETURNS TABLE (user_id uuid, role text)
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT m.user_id, m.role FROM public.clinic_members_cache m
   WHERE m.clinic_id = app.current_clinic_id()
$$;
ALTER FUNCTION app.current_clinic_members() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.current_clinic_members() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_clinic_members() TO clinic_app;

-- Clinic-scoped. On write, the drug must be one the clinic can see (global or its own custom
-- brand; the subquery runs under the caller's RLS) and the doctor an active member of the clinic.
-- Without these, a foreign key alone would let Clinic A point at Clinic B's custom brand id.
GRANT SELECT, INSERT, UPDATE, DELETE ON doctor_formulary TO clinic_app;
CREATE POLICY clinic_isolation ON doctor_formulary FOR ALL TO clinic_app
  USING (clinic_id = app.current_clinic_id())
  WITH CHECK (
    clinic_id = app.current_clinic_id()
    AND drug_id IN (SELECT d.id FROM drugs_master d)
    AND doctor_id IN (
      SELECT m.user_id FROM app.current_clinic_members() m
    )
  );
