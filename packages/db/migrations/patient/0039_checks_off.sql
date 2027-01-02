-- T-190 · patient 0039: an approved prescription keeps which checks were switched off (D-067).
--
-- checks_off names the checks a Super Admin had switched off for the clinic at the approval. Like
-- everything on an approved prescription it cannot be changed afterwards (0003).
--
-- A missing dose, frequency or duration is still refused, unless 'missing_dose' is in that list.
-- Every medicine needs a name either way, and a dose is either there or null, never blank.

CREATE FUNCTION app.rx_is_named(rx jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(jsonb_typeof(rx -> 'medications') = 'array', false)
     AND NOT EXISTS (
       SELECT 1
         FROM jsonb_array_elements(rx -> 'medications') AS m(drug)
        WHERE coalesce(jsonb_typeof(drug), 'null') <> 'object'
           OR coalesce(jsonb_typeof(drug -> 'generic_salt'), 'null') NOT IN ('string', 'null')
           OR btrim(drug ->> 'generic_salt') = ''
           OR btrim(coalesce(drug ->> 'brand', drug ->> 'generic_salt', '')) = ''
           OR coalesce(jsonb_typeof(drug -> 'dose'), 'null') NOT IN ('string', 'null')
           OR btrim(drug ->> 'dose') = ''
     )
$$;
REVOKE ALL ON FUNCTION app.rx_is_named(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rx_is_named(jsonb) TO clinic_app;

ALTER TABLE public.prescriptions
  ADD COLUMN checks_off text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT prescriptions_checks_off_valid
    CHECK (array_position(checks_off, NULL) IS NULL
           AND checks_off <@ ARRAY['allergy', 'duplicate', 'max_dose', 'schedule', 'missing_dose']
           AND (status = 'approved' OR cardinality(checks_off) = 0)),
  DROP CONSTRAINT prescriptions_approved_rx_complete,
  ADD CONSTRAINT prescriptions_approved_rx_complete
    CHECK (status <> 'approved' OR app.rx_is_approvable(structured_rx)
           OR ('missing_dose' = ANY (checks_off) AND app.rx_is_named(structured_rx)));
