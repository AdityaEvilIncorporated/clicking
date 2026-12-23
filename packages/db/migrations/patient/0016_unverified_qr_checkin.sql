-- T-081 · patient 0016: QR self check-in becomes an UNVERIFIED request.
-- Replaces the T-043 helpers (0013), which showed who attends a clinic to anyone who knew a phone
-- number and let a stranger write consent rows for an existing patient. From here on the public path:
--   * has no lookup: app.public_qr_lookup_family is dropped, for every role;
--   * never reads or writes patients, consents or encounters. It stores what the visitor typed, so
--     its reply cannot depend on whether a phone number or patient exists;
--   * cannot be pointed at a patient: the function takes no patient id and returns no ids.
-- Reception turns a request into a visit (match or create, then consents) as a signed-in member,
-- under normal RLS, in the qr-checkin dock's API.
--
-- Migration order (as in 0015): patient migrations run before dock migrations, so the dock table is
-- reached through public.dk_qr_checkin_insert_request (docks/qr-checkin/db/migrations/0002), which
-- only clinic_security may execute.

DROP FUNCTION app.public_qr_lookup_family(uuid, text);
DROP FUNCTION app.public_qr_submit_checkin(uuid, text, uuid, text, integer, text, text, boolean, boolean, text);

-- The definer role loses the writes that only the old submit function used. It keeps
-- audit_logs INSERT (0015 and below) and encounters SELECT (0014, the TV board).
DROP POLICY security_qr_insert ON public.patients;
DROP POLICY security_qr_insert ON public.consents;
DROP POLICY security_qr_insert ON public.encounters;
DROP POLICY security_qr_insert ON public.event_outbox;
REVOKE INSERT ON public.patients, public.consents, public.encounters, public.event_outbox
  FROM clinic_security;

CREATE FUNCTION app.public_qr_submit_checkin(
  p_clinic_id         uuid,
  p_phone             text,
  p_full_name         text,
  p_age_years         integer,
  p_sex               text,
  p_symptom_chip      text,
  p_consent_whatsapp  boolean,
  p_consent_ambient   boolean,
  p_language          text
)
RETURNS TABLE (
  token_number   integer,
  waiting_ahead  integer
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_ctx      uuid := app.current_clinic_id();
  v_name     text := left(btrim(coalesce(p_full_name, '')), 120);
  v_symptom  text := nullif(left(btrim(coalesce(p_symptom_chip, '')), 80), '');
  v_lang     text := coalesce(nullif(btrim(p_language), ''), 'en');
  v_id       uuid;
  v_token    integer;
  v_waiting  integer;
BEGIN
  IF v_ctx IS NOT NULL AND v_ctx IS DISTINCT FROM p_clinic_id THEN
    RAISE EXCEPTION 'not allowed for another clinic' USING ERRCODE = '42501';
  END IF;
  IF p_clinic_id IS NULL OR NOT app.dock_enabled(p_clinic_id, 'qr-checkin') THEN
    RAISE EXCEPTION 'qr-checkin dock is not enabled' USING ERRCODE = '42501';
  END IF;
  IF p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'valid E.164 phone is required' USING ERRCODE = '22023';
  END IF;
  IF v_name = '' THEN
    RAISE EXCEPTION 'full_name is required' USING ERRCODE = '22023';
  END IF;
  IF p_age_years IS NOT NULL AND (p_age_years < 0 OR p_age_years > 130) THEN
    RAISE EXCEPTION 'age_years out of range' USING ERRCODE = '22023';
  END IF;
  IF p_sex IS NOT NULL AND p_sex NOT IN ('male', 'female', 'other') THEN
    RAISE EXCEPTION 'invalid sex' USING ERRCODE = '22023';
  END IF;
  IF v_lang NOT IN ('en', 'hi') THEN
    RAISE EXCEPTION 'language must be en or hi' USING ERRCODE = '22023';
  END IF;
  IF to_regprocedure('public.dk_qr_checkin_insert_request(uuid,text,text,integer,text,text,boolean,boolean,text)') IS NULL THEN
    RAISE EXCEPTION 'qr-checkin dock is not installed' USING ERRCODE = '42501';
  END IF;

  EXECUTE
    'SELECT request_id, token_number, waiting_ahead
       FROM public.dk_qr_checkin_insert_request($1, $2, $3, $4, $5, $6, $7, $8, $9)'
    INTO v_id, v_token, v_waiting
    USING p_clinic_id, p_phone, v_name, p_age_years, p_sex, v_symptom,
          coalesce(p_consent_whatsapp, false), coalesce(p_consent_ambient, false), v_lang;

  INSERT INTO public.audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (
    p_clinic_id,
    NULL,
    'qr_checkin.submitted',
    'qr_checkin',
    v_id,
    jsonb_build_object('token_number', v_token, 'language', v_lang)
  );

  token_number := v_token;
  waiting_ahead := v_waiting;
  RETURN NEXT;
END
$$;

ALTER FUNCTION app.public_qr_submit_checkin(uuid, text, text, integer, text, text, boolean, boolean, text) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.public_qr_submit_checkin(uuid, text, text, integer, text, text, boolean, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_qr_submit_checkin(uuid, text, text, integer, text, text, boolean, boolean, text) TO clinic_app;
