-- T-138 · patient 0027: the consent notice changed, and an agreement counts only for the notice in
-- use.
--
-- 1. app.consent_notice_version() is the version in use. It must equal CONSENT_NOTICE_VERSION in
--    packages/schemas/src/consent.ts (consent-notice.db.test.ts compares them). To change the
--    notice, replace this function in a new migration and change the words and version there.
-- 2. app.latest_consent() is the only place in SQL that says whether a patient agrees. Automatic
--    WhatsApp (0023), the front desk, follow-ups and lab messages ask it.
-- 3. The self check-in passes on the version that was on the phone. A box ticked under any other
--    version, or without one, does not count as ticked; the visitor is still checked in.

CREATE FUNCTION app.consent_notice_version() RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$ SELECT '2026-12-v3'::text $$;

-- The patient's latest answer: do they agree to the notice in use, and in which language were they
-- asked? No row when they never answered. On a tie the refusal wins. Runs with the caller's rights,
-- so row security still hides other clinics.
CREATE FUNCTION app.latest_consent(p_clinic_id uuid, p_patient_id uuid, p_purpose text)
RETURNS TABLE (agreed boolean, language text)
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT k.granted AND k.notice_version = app.consent_notice_version(), k.language
    FROM public.consents k
   WHERE k.clinic_id = p_clinic_id AND k.patient_id = p_patient_id AND k.purpose = p_purpose
   ORDER BY k.recorded_at DESC, k.granted ASC
   LIMIT 1
$$;

REVOKE ALL ON FUNCTION app.consent_notice_version(), app.latest_consent(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.consent_notice_version(), app.latest_consent(uuid, uuid, text) TO clinic_app;

-- ───────────── Automatic WhatsApp ─────────────

-- As in 0023, but asking app.latest_consent().
CREATE OR REPLACE FUNCTION app.whatsapp_block_reason(p_clinic_id uuid, p_patient_id uuid) RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_limit integer;
  v_phone text;
  v_granted boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('whatsapp:' || p_clinic_id::text, 0));
  SELECT w.monthly_limit INTO v_limit
    FROM public.whatsapp_clinics w WHERE w.clinic_id = p_clinic_id AND w.enabled;
  IF v_limit IS NULL THEN RETURN 'off'; END IF;

  -- No decision means no, and so does an agreement to an older notice.
  SELECT c.agreed INTO v_granted FROM app.latest_consent(p_clinic_id, p_patient_id, 'whatsapp_rx') c;
  IF v_granted IS NOT TRUE THEN RETURN 'no_consent'; END IF;

  SELECT p.phone INTO v_phone FROM public.patients p
   WHERE p.clinic_id = p_clinic_id AND p.id = p_patient_id;
  IF v_phone IS NULL OR EXISTS (SELECT 1 FROM public.whatsapp_opt_outs o WHERE o.phone = v_phone) THEN
    RETURN 'opted_out';
  END IF;

  -- Everything handed over this month counts, also when the outcome is unknown: Meta may charge it.
  IF (SELECT count(*) FROM public.whatsapp_messages m
       WHERE m.clinic_id = p_clinic_id
         AND m.created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'
         AND m.status <> 'waiting'
         AND (m.status <> 'failed' OR m.reason = 'unknown' OR m.sent_at IS NOT NULL)) >= v_limit THEN
    RETURN 'limit_reached';
  END IF;
  RETURN NULL;
END
$$;

-- As in 0023, but asking app.latest_consent().
CREATE OR REPLACE FUNCTION app.whatsapp_plan() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_added integer;
BEGIN
  PERFORM public.dk_followup_reminders_ingest(w.clinic_id)
     FROM public.whatsapp_clinics w
    WHERE w.enabled AND EXISTS (
      SELECT 1 FROM public.clinic_docks_cache d
       WHERE d.clinic_id = w.clinic_id AND d.dock_id = 'followup-reminders'
         AND (d.expires_at IS NULL OR d.expires_at > now()));

  INSERT INTO public.whatsapp_messages
    (clinic_id, patient_id, kind, entity_id, language, details, idempotency_key, status)
  SELECT r.clinic_id, r.patient_id, r.kind, r.entity_id, c.language, r.details,
         r.kind || ':' || r.entity_id || ':' || (r.details ->> 'date') || coalesce('T' || (r.details ->> 'time'), ''),
         'waiting'
    FROM (
      SELECT 'followup_reminder'::text AS kind, 'followup-reminders'::text AS dock_id, f.*
        FROM public.dk_followup_reminders_due() f
      UNION ALL
      SELECT 'appointment_reminder', 'appointments', a.* FROM public.dk_appointments_due() a
    ) r
    JOIN public.whatsapp_clinics w ON w.clinic_id = r.clinic_id AND w.enabled
    JOIN public.clinic_docks_cache d ON d.clinic_id = r.clinic_id AND d.dock_id = r.dock_id
     AND (d.expires_at IS NULL OR d.expires_at > now())
    JOIN public.patients p ON p.clinic_id = r.clinic_id AND p.id = r.patient_id
    JOIN LATERAL app.latest_consent(r.clinic_id, r.patient_id, 'whatsapp_rx') c ON c.agreed
   WHERE NOT EXISTS (SELECT 1 FROM public.whatsapp_opt_outs o WHERE o.phone = p.phone)
  ON CONFLICT (clinic_id, idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_added = ROW_COUNT;
  RETURN v_added;
END
$$;

-- ───────────── Self check-in ─────────────

-- As in 0016, with the version on the phone passed on to the dock. The API from before this
-- migration leaves it out, which still checks the visitor in.
DROP FUNCTION app.public_qr_submit_checkin(uuid, text, text, integer, text, text, boolean, boolean, text);

CREATE FUNCTION app.public_qr_submit_checkin(
  p_clinic_id         uuid,
  p_phone             text,
  p_full_name         text,
  p_age_years         integer,
  p_sex               text,
  p_symptom_chip      text,
  p_consent_whatsapp  boolean,
  p_consent_ambient   boolean,
  p_language          text,
  p_notice_version    text DEFAULT NULL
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
  IF to_regprocedure('public.dk_qr_checkin_insert_request(uuid,text,text,integer,text,text,boolean,boolean,text,text)') IS NULL THEN
    RAISE EXCEPTION 'qr-checkin dock is not installed' USING ERRCODE = '42501';
  END IF;

  EXECUTE
    'SELECT request_id, token_number, waiting_ahead
       FROM public.dk_qr_checkin_insert_request($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)'
    INTO v_id, v_token, v_waiting
    USING p_clinic_id, p_phone, v_name, p_age_years, p_sex, v_symptom,
          coalesce(p_consent_whatsapp, false), coalesce(p_consent_ambient, false), v_lang, p_notice_version;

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

ALTER FUNCTION app.public_qr_submit_checkin(uuid, text, text, integer, text, text, boolean, boolean, text, text) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.public_qr_submit_checkin(uuid, text, text, integer, text, text, boolean, boolean, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_qr_submit_checkin(uuid, text, text, integer, text, text, boolean, boolean, text, text) TO clinic_app;
