-- T-099 · patient 0018: one patient search for the whole clinic, used by the patient directory and
-- the front desk, plus the indexes behind the paged list and "last visit".
--
-- SECURITY INVOKER on purpose: the caller's RLS policy on patients picks the clinic, so the
-- function can't see more than its caller. The search text is compared as plain text (strpos,
-- starts_with), never as a LIKE pattern, so % and _ mean themselves.

CREATE INDEX patients_clinic_created_idx ON patients (clinic_id, created_at DESC, id DESC);
CREATE INDEX encounters_patient_idx ON encounters (clinic_id, patient_id, created_at DESC);

-- At most 50 patients, best match first (rank 1 = best). Matches part of a name, phone or ABHA
-- number. Phone and ABHA numbers are compared by digits, so spaces, dashes, +91 and a leading 0
-- in the typed text don't matter. Match quality: 0 whole value, 1 start, 2 start of a later word
-- or end of a phone number, 3 anywhere else. Equal matches are ordered by name.
CREATE FUNCTION app.search_patients(p_text text) RETURNS TABLE (patient_id uuid, rank bigint)
LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER
SET search_path = pg_catalog
-- The RLS policy calls app.current_clinic_id(). Through an index it runs once; in a sequential
-- scan it runs for every row, which takes seconds on a large clinic.
SET enable_seqscan = off
AS $$
  -- MATERIALIZED throughout: each text step runs once, not again for every comparison.
  WITH typed AS MATERIALIZED (
    SELECT t.q,
           CASE WHEN t.q ~ '^[-+() 0-9]+$' THEN nullif(regexp_replace(t.q, '[^0-9]', '', 'g'), '') END AS d
      FROM (SELECT lower(btrim(regexp_replace(p_text, '\s+', ' ', 'g'))) AS q) AS t
     WHERE t.q <> ''
  ),
  needle AS MATERIALIZED (
    SELECT q, d, CASE WHEN d LIKE '0%' THEN nullif(ltrim(d, '0'), '') ELSE d END AS bare FROM typed
  ),
  person AS MATERIALIZED (
    SELECT p.id,
           p.created_at,
           lower(p.full_name) AS name,
           substr(p.phone, 2) AS phone,
           CASE WHEN p.phone LIKE '+91%' THEN substr(p.phone, 4) ELSE substr(p.phone, 2) END AS local,
           replace(p.abha_number, '-', '') AS abha
      FROM public.patients p
  ),
  scored AS (
    SELECT p.id, p.name, p.created_at,
           least(
             CASE
               WHEN p.name = n.q THEN 0
               WHEN starts_with(p.name, n.q) THEN 1
               WHEN strpos(p.name, ' ' || n.q) > 0 THEN 2
               WHEN strpos(p.name, n.q) > 0 THEN 3
             END,
             CASE
               WHEN n.d IS NULL THEN NULL
               WHEN n.bare IN (p.phone, p.local) THEN 0
               WHEN starts_with(p.local, n.bare) OR starts_with(p.phone, n.bare) THEN 1
               WHEN right(p.phone, length(n.d)) = n.d THEN 2
               WHEN strpos(p.phone, n.d) > 0 THEN 3
             END,
             CASE
               WHEN n.d IS NULL THEN NULL
               WHEN p.abha = n.d THEN 0
               WHEN starts_with(p.abha, n.d) THEN 1
               WHEN strpos(p.abha, n.d) > 0 THEN 3
             END
           ) AS quality
      FROM person p CROSS JOIN needle n
  ),
  best AS (
    -- Keep 50 while sorting instead of sorting every match. COLLATE "C" makes that sort cheap.
    SELECT s.id, s.quality, s.name COLLATE "C" AS name, s.created_at
      FROM scored s
     WHERE s.quality IS NOT NULL
     ORDER BY s.quality, s.name COLLATE "C", s.created_at, s.id
     LIMIT 50
  )
  SELECT b.id, row_number() OVER (ORDER BY b.quality, b.name, b.created_at, b.id)
    FROM best b
   ORDER BY 2
$$;

REVOKE ALL ON FUNCTION app.search_patients(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.search_patients(text) TO clinic_app;
