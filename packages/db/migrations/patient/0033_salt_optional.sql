-- D-057 · patient 0033: a medicine may be approved without a salt.
--
-- The doctor types a name that is not in the medicine list and need not add its salt. Such a
-- medicine still needs a name, dose, frequency and duration, and the page says that it was not
-- checked. The function is replaced in place: the CHECK of 0004 uses it, and everything approved
-- before passes the looser rule too.

CREATE OR REPLACE FUNCTION app.rx_is_approvable(rx jsonb) RETURNS boolean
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
           OR coalesce(jsonb_typeof(drug -> 'dose'), 'null') <> 'string'
           OR btrim(drug ->> 'dose') = ''
           OR coalesce(jsonb_typeof(drug -> 'frequency'), 'null') = 'null'
           OR coalesce(jsonb_typeof(drug -> 'duration'), 'null') = 'null'
     )
$$;
