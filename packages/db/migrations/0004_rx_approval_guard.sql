-- T-005 · 0004: the database refuses an approved prescription with a missing required field.
-- Defence in depth for AGENTS A1.3 / D-007: unspoken values stay null and block approval. The API
-- checks ApprovableRxSchema first; this deterministic CHECK makes a bypass impossible at the DB.
-- Every medicine in an approved structured_rx needs generic_salt, dose (non-empty strings),
-- frequency and duration (non-null). An advice-only Rx (no medicines) is approvable.

CREATE FUNCTION app.rx_is_approvable(rx jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(jsonb_typeof(rx -> 'medications') = 'array', false)
     AND NOT EXISTS (
       SELECT 1
         FROM jsonb_array_elements(rx -> 'medications') AS m(drug)
        WHERE coalesce(jsonb_typeof(drug), 'null') <> 'object'
           OR coalesce(jsonb_typeof(drug -> 'generic_salt'), 'null') <> 'string'
           OR btrim(drug ->> 'generic_salt') = ''
           OR coalesce(jsonb_typeof(drug -> 'dose'), 'null') <> 'string'
           OR btrim(drug ->> 'dose') = ''
           OR coalesce(jsonb_typeof(drug -> 'frequency'), 'null') = 'null'
           OR coalesce(jsonb_typeof(drug -> 'duration'), 'null') = 'null'
     )
$$;
REVOKE ALL ON FUNCTION app.rx_is_approvable(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rx_is_approvable(jsonb) TO clinic_app;

ALTER TABLE prescriptions
  ADD CONSTRAINT prescriptions_approved_rx_complete
  CHECK (status <> 'approved' OR app.rx_is_approvable(structured_rx));
