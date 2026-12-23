-- Dock qr-checkin · 0002 (T-081): a submission is an unverified request until reception handles it.
-- It holds what the visitor typed and a check-in number (Q-n). It has no patient, visit or consent
-- until a signed-in staff member confirms it.

DROP FUNCTION public.dk_qr_checkin_record_submission(uuid, uuid, uuid, text, text, boolean, boolean, text, integer);

ALTER TABLE dk_qr_checkin_submissions
  ALTER COLUMN encounter_id DROP NOT NULL,
  ALTER COLUMN patient_id DROP NOT NULL,
  ADD COLUMN status text NOT NULL DEFAULT 'unverified'
    CHECK (status IN ('unverified', 'confirmed', 'dismissed')),
  ADD COLUMN full_name text,
  ADD COLUMN age_years integer CHECK (age_years BETWEEN 0 AND 130),
  ADD COLUMN sex text CHECK (sex IN ('male', 'female', 'other')),
  -- The notice the visitor saw next to the consent boxes, copied to consents on confirmation.
  ADD COLUMN notice_version text NOT NULL DEFAULT '2026-12-v1' CHECK (btrim(notice_version) <> ''),
  ADD COLUMN handled_by uuid,
  ADD COLUMN handled_at timestamptz;

-- Rows written before this migration already have a patient and a visit.
UPDATE dk_qr_checkin_submissions s
   SET status = 'confirmed',
       full_name = p.full_name,
       age_years = p.age_years,
       sex = p.sex
  FROM patients p
 WHERE p.clinic_id = s.clinic_id AND p.id = s.patient_id;

ALTER TABLE dk_qr_checkin_submissions
  ALTER COLUMN full_name SET NOT NULL,
  ADD CONSTRAINT dk_qr_checkin_submissions_full_name_check
    CHECK (btrim(full_name) <> ''),
  -- Linked to a patient and visit exactly when confirmed.
  ADD CONSTRAINT dk_qr_checkin_submissions_link_check CHECK (
    (status = 'confirmed') = (patient_id IS NOT NULL)
    AND (status = 'confirmed') = (encounter_id IS NOT NULL)
  );

COMMENT ON COLUMN dk_qr_checkin_submissions.token_number IS
  'Check-in number shown to the visitor as Q-n (per clinic, per IST day). Not the queue token.';
COMMENT ON COLUMN dk_qr_checkin_submissions.consent_whatsapp IS
  'What the visitor ticked: a request, not a consent. See consents for the record.';
COMMENT ON COLUMN dk_qr_checkin_submissions.consent_ambient IS
  'What the visitor ticked: a request, not a consent. See consents for the record.';

-- Only writer on the public path. Runs as the migration owner so the table keeps exactly the
-- dock_isolation and migration_owner policies. Executable by clinic_security only: callers go
-- through app.public_qr_submit_checkin (patient 0016), which checks the clinic, dock and input.
CREATE FUNCTION public.dk_qr_checkin_insert_request(
  p_clinic_id         uuid,
  p_phone             text,
  p_full_name         text,
  p_age_years         integer,
  p_sex               text,
  p_symptom_chip      text,
  p_consent_whatsapp  boolean,
  p_consent_ambient   boolean,
  p_language          text
) RETURNS TABLE (
  request_id     uuid,
  token_number   integer,
  waiting_ahead  integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  v_today    date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_id       uuid;
  v_token    integer;
  v_waiting  integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_clinic_id::text || ':qr_checkin'));

  SELECT coalesce(max(s.token_number), 0) + 1,
         count(*) FILTER (WHERE s.status = 'unverified')::int
    INTO v_token, v_waiting
    FROM public.dk_qr_checkin_submissions s
   WHERE s.clinic_id = p_clinic_id
     AND (s.checked_in_at AT TIME ZONE 'Asia/Kolkata')::date = v_today;

  SELECT v_waiting + count(*)::int
    INTO v_waiting
    FROM public.encounters e
   WHERE e.clinic_id = p_clinic_id
     AND e.status = 'waiting'
     AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date = v_today;

  INSERT INTO public.dk_qr_checkin_submissions (
    clinic_id, phone, full_name, age_years, sex, symptom_chip,
    consent_whatsapp, consent_ambient, language, token_number
  )
  VALUES (
    p_clinic_id, p_phone, p_full_name, p_age_years, p_sex, p_symptom_chip,
    p_consent_whatsapp, p_consent_ambient, p_language, v_token
  )
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_token, v_waiting;
END
$$;

REVOKE ALL ON FUNCTION public.dk_qr_checkin_insert_request(uuid, text, text, integer, text, text, boolean, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dk_qr_checkin_insert_request(uuid, text, text, integer, text, text, boolean, boolean, text) TO clinic_security;
