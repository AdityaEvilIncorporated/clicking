-- Dock qr-checkin · 0001: self check-in submissions table + public submission recorder.
-- Applied to every PATIENT DB (D-024). The catalogue row is in ../catalog.sql (control plane).
-- Dock tables: dk_qr_checkin_*, clinic_id uuid NOT NULL, RLS via app.enable_dock_rls (AGENTS A1.2).

CREATE TABLE dk_qr_checkin_submissions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id         uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  encounter_id      uuid NOT NULL,
  patient_id        uuid NOT NULL,
  phone             text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  symptom_chip      text CHECK (symptom_chip IS NULL OR length(btrim(symptom_chip)) BETWEEN 1 AND 80),
  consent_whatsapp  boolean NOT NULL DEFAULT false,
  consent_ambient   boolean NOT NULL DEFAULT false,
  language          text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi')),
  token_number      integer NOT NULL CHECK (token_number > 0),
  checked_in_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, encounter_id),
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters (clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients (clinic_id, id)
);
CREATE INDEX dk_qr_checkin_submissions_clinic_idx
  ON dk_qr_checkin_submissions (clinic_id, checked_in_at DESC);

SELECT app.enable_dock_rls('public.dk_qr_checkin_submissions', 'qr-checkin');

-- Unauthenticated C4 submission recorder (SECURITY DEFINER under migration_owner so dk_ table keeps
-- strictly ['dock_isolation', 'migration_owner'] policies). Validates dock enablement, caller clinic
-- context if present, and existing encounter/patient ownership inside the same clinic.
CREATE FUNCTION public.dk_qr_checkin_record_submission(
  p_clinic_id         uuid,
  p_encounter_id      uuid,
  p_patient_id        uuid,
  p_phone             text,
  p_symptom_chip      text,
  p_consent_whatsapp  boolean,
  p_consent_ambient   boolean,
  p_language          text,
  p_token_number      integer
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_ctx uuid;
  v_id  uuid;
BEGIN
  v_ctx := app.current_clinic_id();
  IF v_ctx IS NOT NULL AND v_ctx IS DISTINCT FROM p_clinic_id THEN
    RAISE EXCEPTION 'not allowed for another clinic' USING ERRCODE = '42501';
  END IF;
  IF p_clinic_id IS NULL OR NOT EXISTS (
    SELECT 1
      FROM public.clinic_docks_cache d
     WHERE d.clinic_id = p_clinic_id
       AND d.dock_id = 'qr-checkin'
       AND (d.expires_at IS NULL OR d.expires_at > now())
  ) THEN
    RAISE EXCEPTION 'qr-checkin dock is not enabled' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM public.encounters e
     WHERE e.clinic_id = p_clinic_id
       AND e.id = p_encounter_id
       AND e.patient_id = p_patient_id
       AND e.token_number = p_token_number
  ) THEN
    RAISE EXCEPTION 'encounter mismatch' USING ERRCODE = '23503';
  END IF;

  INSERT INTO public.dk_qr_checkin_submissions (
    clinic_id,
    encounter_id,
    patient_id,
    phone,
    symptom_chip,
    consent_whatsapp,
    consent_ambient,
    language,
    token_number
  )
  VALUES (
    p_clinic_id,
    p_encounter_id,
    p_patient_id,
    p_phone,
    nullif(left(btrim(coalesce(p_symptom_chip, '')), 80), ''),
    coalesce(p_consent_whatsapp, false),
    coalesce(p_consent_ambient, false),
    coalesce(nullif(btrim(p_language), ''), 'en'),
    p_token_number
  )
  ON CONFLICT (clinic_id, encounter_id) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT s.id INTO v_id
      FROM public.dk_qr_checkin_submissions s
     WHERE s.clinic_id = p_clinic_id AND s.encounter_id = p_encounter_id;
  END IF;

  RETURN v_id;
END
$$;

REVOKE ALL ON FUNCTION public.dk_qr_checkin_record_submission(uuid, uuid, uuid, text, text, boolean, boolean, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dk_qr_checkin_record_submission(uuid, uuid, uuid, text, text, boolean, boolean, text, integer) TO clinic_app;
