-- Dock qr-checkin · 0003 (T-138): the notice version saved with a check-in is the one the phone
-- showed. The old default would have saved a fixed version whatever was on the screen, so there is
-- none any more: a row without a version is refused.

ALTER TABLE dk_qr_checkin_submissions ALTER COLUMN notice_version DROP DEFAULT;

COMMENT ON COLUMN dk_qr_checkin_submissions.notice_version IS
  'The notice on the visitor''s phone, as the page reported it; "not reported" when it did not.';

DROP FUNCTION public.dk_qr_checkin_insert_request(uuid, text, text, integer, text, text, boolean, boolean, text);

-- As in 0002, plus the notice version. Called by app.public_qr_submit_checkin (patient 0027).
CREATE FUNCTION public.dk_qr_checkin_insert_request(
  p_clinic_id         uuid,
  p_phone             text,
  p_full_name         text,
  p_age_years         integer,
  p_sex               text,
  p_symptom_chip      text,
  p_consent_whatsapp  boolean,
  p_consent_ambient   boolean,
  p_language          text,
  p_notice_version    text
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
  -- Ticks count only for the words in use now. Otherwise reception asks at the desk.
  v_current  boolean := coalesce(p_notice_version = app.consent_notice_version(), false);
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
    consent_whatsapp, consent_ambient, language, notice_version, token_number
  )
  VALUES (
    p_clinic_id, p_phone, p_full_name, p_age_years, p_sex, p_symptom_chip,
    p_consent_whatsapp AND v_current, p_consent_ambient AND v_current, p_language,
    coalesce(nullif(left(btrim(p_notice_version), 40), ''), 'not reported'), v_token
  )
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_token, v_waiting;
END
$$;

REVOKE ALL ON FUNCTION public.dk_qr_checkin_insert_request(uuid, text, text, integer, text, text, boolean, boolean, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dk_qr_checkin_insert_request(uuid, text, text, integer, text, text, boolean, boolean, text, text) TO clinic_security;
