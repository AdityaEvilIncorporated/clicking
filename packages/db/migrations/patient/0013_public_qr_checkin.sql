-- T-043 · patient 0013: narrow SECURITY DEFINER helpers for public C4 QR self check-in.
-- Runs as clinic_security (non-superuser safe per L-042). Only operates when app.dock_enabled(clinic_id, 'qr-checkin')
-- is true, exposes only minimal non-sensitive family chip fields on lookup (never allergies/history/Rx),
-- and records zero-PII audit_logs + event_outbox rows.

GRANT SELECT ON public.clinic_docks_cache TO clinic_security;

GRANT INSERT (clinic_id, phone, full_name, age_years, sex) ON public.patients TO clinic_security;
CREATE POLICY security_qr_insert ON public.patients FOR INSERT TO clinic_security
  WITH CHECK (true);

GRANT INSERT (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
  ON public.consents TO clinic_security;
CREATE POLICY security_qr_insert ON public.consents FOR INSERT TO clinic_security
  WITH CHECK (true);

GRANT SELECT, INSERT ON public.encounters TO clinic_security;
CREATE POLICY security_qr_select ON public.encounters FOR SELECT TO clinic_security
  USING (true);
CREATE POLICY security_qr_insert ON public.encounters FOR INSERT TO clinic_security
  WITH CHECK (true);

GRANT INSERT (clinic_id, type, idempotency_key, payload) ON public.event_outbox TO clinic_security;
CREATE POLICY security_qr_insert ON public.event_outbox FOR INSERT TO clinic_security
  WITH CHECK (true);

GRANT INSERT (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
  ON public.audit_logs TO clinic_security;
CREATE POLICY security_qr_insert ON public.audit_logs FOR INSERT TO clinic_security
  WITH CHECK (true);

-- Look up matching family member chips by (clinic_id, normalized E.164 phone) when qr-checkin is ON.
-- Returns ONLY id + first name + age_years + sex (zero allergies, zero clinical history).
CREATE FUNCTION app.public_qr_lookup_family(
  p_clinic_id  uuid,
  p_phone      text
)
RETURNS TABLE (
  id            uuid,
  display_name  text,
  age_years     integer,
  sex           text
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
  IF p_clinic_id IS NULL OR NOT app.dock_enabled(p_clinic_id, 'qr-checkin') THEN
    RAISE EXCEPTION 'qr-checkin dock is not enabled' USING ERRCODE = '42501';
  END IF;
  IF p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    coalesce(nullif(split_part(btrim(p.full_name), ' ', 1), ''), 'Patient') AS display_name,
    p.age_years,
    p.sex
  FROM public.patients p
  WHERE p.clinic_id = p_clinic_id
    AND p.phone = p_phone
  ORDER BY p.created_at ASC, p.id ASC
  LIMIT 12;
END
$$;

-- Atomically create/reuse patient, record unbundled DPDP consents, allocate IST daily token,
-- insert waiting encounter + event_outbox + zero-PII audit_logs.
CREATE FUNCTION app.public_qr_submit_checkin(
  p_clinic_id         uuid,
  p_phone             text,
  p_patient_id        uuid,
  p_full_name         text,
  p_age_years         integer,
  p_sex               text,
  p_symptom_chip      text,
  p_consent_whatsapp  boolean,
  p_consent_ambient   boolean,
  p_language          text
)
RETURNS TABLE (
  encounter_id   uuid,
  patient_id     uuid,
  token_number   integer,
  waiting_ahead  integer,
  display_name   text
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_ctx           uuid;
  v_patient_id    uuid;
  v_display_name  text;
  v_encounter_id  uuid;
  v_token_number  integer;
  v_queue_pos     integer;
  v_waiting       integer;
  v_vitals        jsonb;
  v_lang          text := coalesce(nullif(btrim(p_language), ''), 'en');
  v_symptom       text := nullif(left(btrim(coalesce(p_symptom_chip, '')), 80), '');
BEGIN
  v_ctx := app.current_clinic_id();
  IF v_ctx IS NOT NULL AND v_ctx IS DISTINCT FROM p_clinic_id THEN
    RAISE EXCEPTION 'not allowed for another clinic' USING ERRCODE = '42501';
  END IF;
  IF p_clinic_id IS NULL OR NOT app.dock_enabled(p_clinic_id, 'qr-checkin') THEN
    RAISE EXCEPTION 'qr-checkin dock is not enabled' USING ERRCODE = '42501';
  END IF;
  IF p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'valid E.164 phone is required' USING ERRCODE = '22023';
  END IF;
  IF v_lang NOT IN ('en', 'hi') THEN
    RAISE EXCEPTION 'language must be en or hi' USING ERRCODE = '22023';
  END IF;

  IF p_patient_id IS NOT NULL THEN
    SELECT p.id, coalesce(nullif(split_part(btrim(p.full_name), ' ', 1), ''), 'Patient')
      INTO v_patient_id, v_display_name
      FROM public.patients p
     WHERE p.clinic_id = p_clinic_id
       AND p.id = p_patient_id
       AND p.phone = p_phone
     LIMIT 1;
    IF v_patient_id IS NULL THEN
      RAISE EXCEPTION 'patient not found for phone' USING ERRCODE = '22023';
    END IF;
  ELSE
    IF btrim(coalesce(p_full_name, '')) = '' THEN
      RAISE EXCEPTION 'full_name is required for new patient' USING ERRCODE = '22023';
    END IF;
    IF p_age_years IS NOT NULL AND (p_age_years < 0 OR p_age_years > 130) THEN
      RAISE EXCEPTION 'age_years out of range' USING ERRCODE = '22023';
    END IF;
    IF p_sex IS NOT NULL AND p_sex NOT IN ('male', 'female', 'other') THEN
      RAISE EXCEPTION 'invalid sex' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.patients (clinic_id, phone, full_name, age_years, sex)
    VALUES (p_clinic_id, p_phone, left(btrim(p_full_name), 120), p_age_years, p_sex)
    RETURNING id, coalesce(nullif(split_part(btrim(full_name), ' ', 1), ''), 'Patient')
      INTO v_patient_id, v_display_name;
  END IF;

  INSERT INTO public.consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
  VALUES
    (p_clinic_id, v_patient_id, 'whatsapp_rx', coalesce(p_consent_whatsapp, false), '2026-12-v1', v_lang, v_patient_id),
    (p_clinic_id, v_patient_id, 'ambient_recording', coalesce(p_consent_ambient, false), '2026-12-v1', v_lang, v_patient_id);

  PERFORM pg_advisory_xact_lock(hashtext(p_clinic_id::text || ':qr_token'));

  SELECT coalesce(max(e.token_number), 0) + 1
    INTO v_token_number
    FROM public.encounters e
   WHERE e.clinic_id = p_clinic_id
     AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date;

  SELECT coalesce(max(e.queue_position), -1) + 1, count(*)::int
    INTO v_queue_pos, v_waiting
    FROM public.encounters e
   WHERE e.clinic_id = p_clinic_id
     AND e.status = 'waiting';

  v_vitals := CASE
    WHEN v_symptom IS NOT NULL THEN jsonb_build_object('chief_complaint', v_symptom)
    ELSE '{}'::jsonb
  END;

  INSERT INTO public.encounters (clinic_id, patient_id, doctor_id, token_number, status, queue_position, vitals)
  VALUES (p_clinic_id, v_patient_id, NULL, v_token_number, 'waiting', v_queue_pos, v_vitals)
  RETURNING id INTO v_encounter_id;

  INSERT INTO public.event_outbox (clinic_id, type, idempotency_key, payload)
  VALUES (
    p_clinic_id,
    'encounter.created',
    'qr-checkin:' || v_encounter_id::text,
    jsonb_build_object(
      'encounter_id', v_encounter_id,
      'patient_id', v_patient_id,
      'doctor_id', NULL,
      'token_number', v_token_number
    )
  );

  INSERT INTO public.audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (
    p_clinic_id,
    NULL,
    'patient.qr_checkin',
    'encounter',
    v_encounter_id,
    jsonb_build_object(
      'token_number', v_token_number,
      'language', v_lang,
      'consent_whatsapp', coalesce(p_consent_whatsapp, false),
      'consent_ambient', coalesce(p_consent_ambient, false)
    )
  );

  encounter_id := v_encounter_id;
  patient_id := v_patient_id;
  token_number := v_token_number;
  waiting_ahead := v_waiting;
  display_name := v_display_name;
  RETURN NEXT;
END
$$;

ALTER FUNCTION app.public_qr_lookup_family(uuid, text) OWNER TO clinic_security;
ALTER FUNCTION app.public_qr_submit_checkin(uuid, text, uuid, text, integer, text, text, boolean, boolean, text) OWNER TO clinic_security;

REVOKE ALL ON FUNCTION app.public_qr_lookup_family(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.public_qr_submit_checkin(uuid, text, uuid, text, integer, text, text, boolean, boolean, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.public_qr_lookup_family(uuid, text) TO clinic_app;
GRANT EXECUTE ON FUNCTION app.public_qr_submit_checkin(uuid, text, uuid, text, integer, text, text, boolean, boolean, text) TO clinic_app;
