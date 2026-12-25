-- T-095 · patient 0031: the notice says that Google's staff may hear a flagged recording, and the
-- database itself refuses a recording without the patient's agreement.
--
-- 1. The notice in use is 2026-12-v4 (words in packages/schemas/src/consent.ts). Agreements to an
--    older notice stop counting, so every patient is asked again.
-- 2. app.require_recording_consent() is a trigger function for a dock's table with clinic_id and
--    encounter_id. The recording docks put it on the rows they write before sound is kept or sent.

CREATE OR REPLACE FUNCTION app.consent_notice_version() RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$ SELECT '2026-12-v4'::text $$;

-- Runs with the caller's rights: another clinic's visit looks like one without an agreement.
CREATE FUNCTION app.require_recording_consent() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.encounters e
     CROSS JOIN LATERAL app.latest_consent(e.clinic_id, e.patient_id, 'ambient_recording') k
     WHERE e.clinic_id = NEW.clinic_id AND e.id = NEW.encounter_id AND k.agreed
  ) THEN
    RAISE EXCEPTION 'the patient has not agreed to be recorded'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'recording_consent';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.require_recording_consent() FROM PUBLIC;
