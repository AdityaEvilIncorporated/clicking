-- T-163 · patient 0038: human-readable Patient ID (patient_number + patient_code) with
-- per-clinic custom prefix (default 'P', e.g. P-0001, SHC-0001).
-- Atomic per-clinic advisory lock (same pattern as 0019_queue_tokens.sql).
-- Changing clinic_settings.settings.patient_id_prefix only affects newly registered patients;
-- existing patients keep their issued ID forever.

ALTER TABLE public.patients
  ADD COLUMN patient_number integer DEFAULT NULL,
  ADD COLUMN patient_code text DEFAULT NULL;

WITH numbered AS (
  SELECT id,
         row_number() OVER (PARTITION BY clinic_id ORDER BY created_at ASC, id ASC)::integer AS rn
    FROM public.patients
)
UPDATE public.patients p
   SET patient_number = n.rn,
       patient_code = 'P-' || CASE WHEN n.rn < 10000 THEN lpad(n.rn::text, 4, '0') ELSE n.rn::text END
  FROM numbered n
 WHERE p.id = n.id;

ALTER TABLE public.patients
  ALTER COLUMN patient_number SET NOT NULL,
  ALTER COLUMN patient_code SET NOT NULL,
  ADD CONSTRAINT patients_patient_number_positive CHECK (patient_number > 0),
  ADD CONSTRAINT patients_patient_code_format CHECK (patient_code ~ '^[A-Z0-9]{1,6}-[0-9]{4,}$'),
  ADD CONSTRAINT patients_clinic_number_unique UNIQUE (clinic_id, patient_number),
  ADD CONSTRAINT patients_clinic_code_unique UNIQUE (clinic_id, patient_code);

CREATE INDEX patients_clinic_code_idx
  ON public.patients (clinic_id, lower(patient_code));

-- Assigns the next sequential patient_number and prefixed patient_code under a per-clinic lock.
-- Uses a transaction-local counter (savepoint-safe) so bulk INSERT ... SELECT statements never
-- collide with the statement snapshot, while still taking the clinic advisory lock for concurrency.
CREATE FUNCTION app.assign_patient_code() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_raw text;
  v_prefix text := 'P';
  v_key text;
  v_prev integer;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('clinic-os/patient-code/' || NEW.clinic_id::text, 0)
  );

  SELECT upper(btrim(cs.settings->>'patient_id_prefix'))
    INTO v_raw
    FROM public.clinic_settings cs
   WHERE cs.clinic_id = NEW.clinic_id;

  IF v_raw IS NOT NULL AND v_raw ~ '^[A-Z0-9]{1,6}$' THEN
    v_prefix := v_raw;
  END IF;

  v_key := 'soma.pnum_' || replace(NEW.clinic_id::text, '-', '');
  v_prev := nullif(current_setting(v_key, true), '')::integer;

  IF v_prev IS NULL THEN
    SELECT coalesce(max(p.patient_number), 0)
      INTO v_prev
      FROM public.patients p
     WHERE p.clinic_id = NEW.clinic_id;
  END IF;

  IF NEW.patient_number IS NULL THEN
    NEW.patient_number := v_prev + 1;
  END IF;

  PERFORM set_config(v_key, greatest(NEW.patient_number, v_prev)::text, true);

  IF NEW.patient_code IS NULL THEN
    NEW.patient_code := v_prefix || '-' || CASE WHEN NEW.patient_number < 10000 THEN lpad(NEW.patient_number::text, 4, '0') ELSE NEW.patient_number::text END;
  END IF;

  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION app.assign_patient_code() FROM PUBLIC;

CREATE TRIGGER patients_assign_code
  BEFORE INSERT ON public.patients
  FOR EACH ROW
  WHEN (NEW.patient_code IS NULL OR NEW.patient_number IS NULL)
  EXECUTE FUNCTION app.assign_patient_code();

-- Update clinic-wide search so staff can look up patients by Patient ID (e.g. P-0042, shc0042, 42)
-- in addition to name, phone, and ABHA number.
CREATE OR REPLACE FUNCTION app.search_patients(p_text text) RETURNS TABLE (patient_id uuid, rank bigint)
LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER
SET search_path = pg_catalog
SET enable_seqscan = off
AS $$
  WITH typed AS MATERIALIZED (
    SELECT t.q,
           CASE WHEN t.q ~ '^[-+() 0-9]+$' THEN nullif(regexp_replace(t.q, '[^0-9]', '', 'g'), '') END AS d
      FROM (SELECT lower(btrim(regexp_replace(p_text, '\s+', ' ', 'g'))) AS q) AS t
     WHERE t.q <> ''
  ),
  needle AS MATERIALIZED (
    SELECT q,
           d,
           CASE WHEN d LIKE '0%' THEN nullif(ltrim(d, '0'), '') ELSE d END AS bare,
           replace(q, '-', '') AS q_compact
      FROM typed
  ),
  person AS MATERIALIZED (
    SELECT p.id,
           p.created_at,
           lower(p.full_name) AS name,
           lower(p.patient_code) AS code,
           replace(lower(p.patient_code), '-', '') AS code_compact,
           p.patient_number::text AS num_text,
           substr(p.phone, 2) AS phone,
           CASE WHEN p.phone LIKE '+91%' THEN substr(p.phone, 4) ELSE substr(p.phone, 2) END AS local,
           replace(p.abha_number, '-', '') AS abha
      FROM public.patients p
  ),
  scored AS (
    SELECT p.id, p.name, p.created_at,
           least(
             CASE
               WHEN n.q_compact = '' THEN NULL
               WHEN p.code = n.q OR p.code_compact = n.q_compact THEN 0
               WHEN starts_with(p.code, n.q) OR (n.bare IS NOT NULL AND p.num_text = n.bare) THEN 1
               WHEN length(n.q_compact) >= 2 AND strpos(p.code, n.q) > 0 THEN 2
             END,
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

-- Multi-doctor waiting-room TV queue projection (for T-166). Keeps app.lookup_tv_board_queue
-- intact while allowing callers to show all active in_consult tokens across doctors or scope to one.
CREATE FUNCTION app.lookup_tv_board_queue_v2(
  p_clinic_id      uuid,
  p_include_names  boolean DEFAULT false,
  p_doctor_id      uuid DEFAULT NULL
)
RETURNS TABLE (
  encounter_id  uuid,
  doctor_id     uuid,
  token_number  integer,
  status        text,
  display_name  text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_ctx uuid;
BEGIN
  v_ctx := app.current_clinic_id();
  IF v_ctx IS NOT NULL AND v_ctx IS DISTINCT FROM p_clinic_id THEN
    RAISE EXCEPTION 'not allowed for another clinic' USING ERRCODE = '42501';
  END IF;
  IF p_clinic_id IS NULL OR NOT app.dock_enabled(p_clinic_id, 'tv-board') THEN
    RAISE EXCEPTION 'tv-board dock is not enabled' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  (
    SELECT
      e.id AS encounter_id,
      e.doctor_id,
      e.token_number,
      e.status,
      CASE
        WHEN coalesce(p_include_names, false)
          THEN coalesce(nullif(split_part(btrim(p.full_name), ' ', 1), ''), 'Patient')
        ELSE NULL
      END AS display_name
    FROM public.encounters e
    JOIN public.patients p ON p.clinic_id = e.clinic_id AND p.id = e.patient_id
    WHERE e.clinic_id = p_clinic_id
      AND e.status = 'in_consult'
      AND (p_doctor_id IS NULL OR e.doctor_id = p_doctor_id)
      AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date
    ORDER BY e.created_at DESC, e.token_number DESC
    LIMIT 10
  )
  UNION ALL
  (
    SELECT
      e.id AS encounter_id,
      e.doctor_id,
      e.token_number,
      e.status,
      CASE
        WHEN coalesce(p_include_names, false)
          THEN coalesce(nullif(split_part(btrim(p.full_name), ' ', 1), ''), 'Patient')
        ELSE NULL
      END AS display_name
    FROM public.encounters e
    JOIN public.patients p ON p.clinic_id = e.clinic_id AND p.id = e.patient_id
    WHERE e.clinic_id = p_clinic_id
      AND e.status = 'waiting'
      AND (p_doctor_id IS NULL OR e.doctor_id = p_doctor_id)
      AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date
    ORDER BY e.queue_position ASC NULLS LAST, e.token_number ASC, e.created_at ASC
    LIMIT 5
  );
END
$$;

ALTER FUNCTION app.lookup_tv_board_queue_v2(uuid, boolean, uuid) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.lookup_tv_board_queue_v2(uuid, boolean, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_tv_board_queue_v2(uuid, boolean, uuid) TO clinic_app;
