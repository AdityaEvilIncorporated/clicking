-- T-053 · patient 0023: WhatsApp messages that Soma sends by itself.
--
-- whatsapp_messages  one row per message: what it is about, its state and a reason code. Never the
--                    phone number, the text or the prescription link.
-- whatsapp_clinics   copy of the control plane's switch and monthly limit, refreshed every minute
--                    by the sender, so a request needs no extra control-plane query. No row = off.
-- whatsapp_opt_outs  numbers that replied STOP. It covers every clinic, because all of them send
--                    from one number.
--
-- Rules kept here, so that no caller can skip them:
--   * consent, STOP, the clinic's switch and its limit are read in the same transaction that hands
--     a message over for sending (app.whatsapp_block_reason);
--   * a message is handed over once. When the outcome is unknown (time-out, restart) it is marked
--     failed and never sent again by itself: a missing reminder is better than two;
--   * a state only moves forward, so repeated or late callbacks change nothing.
--
-- Dock tables are reached through functions that the docks define (dk_*), looked up at run time.

CREATE TABLE whatsapp_clinics (
  clinic_id      uuid PRIMARY KEY REFERENCES clinic_mirror (clinic_id),
  clinic_name    text NOT NULL,
  enabled        boolean NOT NULL DEFAULT false,
  monthly_limit  integer NOT NULL CHECK (monthly_limit >= 0),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE whatsapp_messages (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id            uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  patient_id           uuid NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('rx_ready', 'followup_reminder', 'appointment_reminder', 'lab_ready')),
  -- The prescription, reminder, booking or lab order.
  entity_id            uuid NOT NULL,
  language             text NOT NULL CHECK (language IN ('en', 'hi')),
  -- {"date": "2026-12-28", "time": "10:30"} for reminders, else {}.
  details              jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object' AND octet_length(details::text) <= 200),
  idempotency_key      text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  status               text NOT NULL CHECK (status IN ('waiting', 'sending', 'sent', 'delivered', 'read', 'failed')),
  reason               text CHECK (reason ~ '^[a-z0-9_]{2,40}$'),
  attempts             integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at      timestamptz NOT NULL DEFAULT now(),
  provider_message_id  text UNIQUE CHECK (length(provider_message_id) BETWEEN 4 AND 300),
  -- Meta's own id for the person, present when they hide their number. Needed to honour STOP.
  provider_user_id     text CHECK (length(provider_user_id) BETWEEN 1 AND 200),
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  sent_at              timestamptz,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, idempotency_key),
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients (clinic_id, id),
  CHECK ((status = 'failed') = (reason IS NOT NULL))
);
CREATE INDEX whatsapp_messages_open_idx ON whatsapp_messages (next_attempt_at) WHERE status IN ('waiting', 'sending');
CREATE INDEX whatsapp_messages_entity_idx ON whatsapp_messages (clinic_id, kind, entity_id, created_at DESC);
CREATE INDEX whatsapp_messages_month_idx ON whatsapp_messages (clinic_id, created_at);
CREATE INDEX whatsapp_messages_user_idx ON whatsapp_messages (provider_user_id) WHERE provider_user_id IS NOT NULL;

CREATE TABLE whatsapp_opt_outs (
  phone         text PRIMARY KEY CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  opted_out_at  timestamptz NOT NULL DEFAULT now()
);

SELECT app.force_rls('public.whatsapp_clinics');
SELECT app.force_rls('public.whatsapp_messages');
SELECT app.force_rls('public.whatsapp_opt_outs');
-- Staff read their own clinic's messages. Every write goes through the functions below.
GRANT SELECT ON whatsapp_messages TO clinic_app;
CREATE POLICY app_read ON whatsapp_messages FOR SELECT TO clinic_app
  USING (clinic_id = app.current_clinic_id());

-- ───────────── The one check ─────────────

-- NULL = may be sent now. The caller holds the clinic's lock, so the count can't be passed twice.
CREATE FUNCTION app.whatsapp_block_reason(p_clinic_id uuid, p_patient_id uuid) RETURNS text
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

  -- The latest decision wins; no decision means no.
  SELECT c.granted INTO v_granted FROM public.consents c
   WHERE c.clinic_id = p_clinic_id AND c.patient_id = p_patient_id AND c.purpose = 'whatsapp_rx'
   ORDER BY c.recorded_at DESC, c.id DESC LIMIT 1;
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

-- ───────────── From a signed-in request ─────────────

-- Adds a message for the caller's clinic. Prescriptions are sent in the same request (status
-- 'sending'), because their link exists only there; the rest wait for the sender.
-- outcome: 'ok', 'already' (sent or on its way), 'unknown' (an earlier try may have arrived), or a
-- block reason. A message that surely did not arrive may be tried again.
CREATE FUNCTION app.whatsapp_add(
  p_kind text, p_entity_id uuid, p_patient_id uuid, p_language text, p_details jsonb, p_key text
) RETURNS TABLE (outcome text, message_id uuid, clinic_name text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_clinic uuid := app.current_clinic_id();
  v_reason text;
  v_status text := CASE WHEN p_kind = 'rx_ready' THEN 'sending' ELSE 'waiting' END;
  v_old public.whatsapp_messages;
BEGIN
  IF v_clinic IS NULL THEN
    RAISE EXCEPTION 'no clinic' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('rx_ready', 'followup_reminder', 'lab_ready') THEN
    RAISE EXCEPTION 'kind not allowed here' USING ERRCODE = '22023';
  END IF;
  v_reason := app.whatsapp_block_reason(v_clinic, p_patient_id);
  SELECT w.clinic_name INTO clinic_name FROM public.whatsapp_clinics w WHERE w.clinic_id = v_clinic;
  IF v_reason IS NOT NULL THEN
    outcome := v_reason; RETURN NEXT; RETURN;
  END IF;

  SELECT * INTO v_old FROM public.whatsapp_messages m
   WHERE m.clinic_id = v_clinic AND m.idempotency_key = p_key FOR UPDATE;
  IF v_old.id IS NOT NULL THEN
    message_id := v_old.id;
    IF v_old.status <> 'failed' THEN
      outcome := 'already';
    ELSIF v_old.reason = 'unknown' THEN
      outcome := 'unknown';
    ELSE
      UPDATE public.whatsapp_messages m
         SET status = v_status, reason = NULL, attempts = CASE WHEN v_status = 'sending' THEN 1 ELSE 0 END,
             next_attempt_at = now(), provider_message_id = NULL, sent_at = NULL,
             language = p_language, created_by = app.current_user_id(), created_at = now(), updated_at = now()
       WHERE m.id = v_old.id;
      outcome := 'ok';
    END IF;
    RETURN NEXT; RETURN;
  END IF;

  INSERT INTO public.whatsapp_messages
    (clinic_id, patient_id, kind, entity_id, language, details, idempotency_key, status, attempts, created_by)
  VALUES (v_clinic, p_patient_id, p_kind, p_entity_id, p_language, coalesce(p_details, '{}'::jsonb), p_key,
          v_status, CASE WHEN v_status = 'sending' THEN 1 ELSE 0 END, app.current_user_id())
  RETURNING id INTO message_id;
  outcome := 'ok';
  RETURN NEXT;
END
$$;

-- ───────────── The sender (Workers Cron, as clinic_storage_sweeper) ─────────────

-- Copies the switches, and closes messages that were being sent when a run stopped. Returns how
-- many messages are ready to go.
CREATE FUNCTION app.whatsapp_sync(p_clinics jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  INSERT INTO public.whatsapp_clinics AS w (clinic_id, clinic_name, enabled, monthly_limit)
  SELECT x.id, x.name, x.enabled, x.monthly_limit
    FROM jsonb_to_recordset(p_clinics) AS x(id uuid, name text, enabled boolean, monthly_limit integer)
    JOIN public.clinic_mirror m ON m.clinic_id = x.id
  ON CONFLICT (clinic_id) DO UPDATE
    SET clinic_name = EXCLUDED.clinic_name, enabled = EXCLUDED.enabled,
        monthly_limit = EXCLUDED.monthly_limit, updated_at = now()
    WHERE (w.clinic_name, w.enabled, w.monthly_limit)
          IS DISTINCT FROM (EXCLUDED.clinic_name, EXCLUDED.enabled, EXCLUDED.monthly_limit);
  UPDATE public.whatsapp_clinics w SET enabled = false, updated_at = now()
   WHERE w.enabled
     AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(p_clinics) AS x(id uuid) WHERE x.id = w.clinic_id);

  UPDATE public.whatsapp_messages SET status = 'failed', reason = 'unknown', updated_at = now()
   WHERE status = 'sending' AND updated_at < now() - interval '10 minutes';

  RETURN (SELECT count(*) FROM public.whatsapp_messages
           WHERE status = 'waiting' AND next_attempt_at <= now());
END
$$;

-- Adds the reminders that are due. Each dock says which; the rules above are checked on sending.
-- People without consent, or who replied STOP, get no row at all.
CREATE FUNCTION app.whatsapp_plan() RETURNS integer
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
    JOIN LATERAL (
      SELECT k.granted, k.language FROM public.consents k
       WHERE k.clinic_id = r.clinic_id AND k.patient_id = r.patient_id AND k.purpose = 'whatsapp_rx'
       ORDER BY k.recorded_at DESC, k.id DESC LIMIT 1
    ) c ON c.granted
   WHERE NOT EXISTS (SELECT 1 FROM public.whatsapp_opt_outs o WHERE o.phone = p.phone)
  ON CONFLICT (clinic_id, idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_added = ROW_COUNT;
  RETURN v_added;
END
$$;

-- Hands over the next message, or nothing. This is the only place where the sender sees a phone
-- number, and only the one it is about to use.
CREATE FUNCTION app.whatsapp_claim()
RETURNS TABLE (message_id uuid, clinic_name text, phone text, kind text, language text, details jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_msg public.whatsapp_messages;
  v_reason text;
BEGIN
  LOOP
    SELECT * INTO v_msg FROM public.whatsapp_messages m
     WHERE m.status = 'waiting' AND m.next_attempt_at <= now()
     ORDER BY m.next_attempt_at, m.created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF v_msg.id IS NULL THEN RETURN; END IF;

    -- The visit may have moved or been cancelled, or staff may have sent it by hand meanwhile.
    v_reason := CASE
      WHEN v_msg.kind = 'followup_reminder'
        AND NOT public.dk_followup_reminders_open(v_msg.clinic_id, v_msg.entity_id, v_msg.details) THEN 'not_needed'
      WHEN v_msg.kind = 'appointment_reminder'
        AND NOT public.dk_appointments_open(v_msg.clinic_id, v_msg.entity_id, v_msg.details) THEN 'not_needed'
      WHEN v_msg.created_at < now() - interval '1 day' THEN 'too_late'
      ELSE app.whatsapp_block_reason(v_msg.clinic_id, v_msg.patient_id)
    END;
    IF v_reason IS NOT NULL THEN
      UPDATE public.whatsapp_messages m SET status = 'failed', reason = v_reason, updated_at = now()
       WHERE m.id = v_msg.id;
      CONTINUE;
    END IF;

    UPDATE public.whatsapp_messages m SET status = 'sending', attempts = m.attempts + 1, updated_at = now()
     WHERE m.id = v_msg.id;
    RETURN QUERY
      SELECT v_msg.id, w.clinic_name, p.phone, v_msg.kind, v_msg.language, v_msg.details
        FROM public.whatsapp_clinics w
        JOIN public.patients p ON p.clinic_id = w.clinic_id AND p.id = v_msg.patient_id
       WHERE w.clinic_id = v_msg.clinic_id;
    RETURN;
  END LOOP;
END
$$;

-- ───────────── What happened to a message ─────────────

-- Shows the outcome in the dock's own list: marked sent, or open again so staff can send it by hand.
CREATE FUNCTION app.whatsapp_tell_dock(p_msg public.whatsapp_messages, p_sent boolean) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF p_msg.kind = 'followup_reminder' THEN
    PERFORM public.dk_followup_reminders_set_sent(p_msg.clinic_id, p_msg.entity_id, p_msg.details, p_sent);
  ELSIF p_msg.kind = 'appointment_reminder' THEN
    PERFORM public.dk_appointments_set_sent(p_msg.clinic_id, p_msg.entity_id, p_msg.details, p_sent);
  END IF;
  INSERT INTO public.audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (p_msg.clinic_id, p_msg.created_by, CASE WHEN p_sent THEN 'whatsapp.sent' ELSE 'whatsapp.failed' END,
          'whatsapp_message', p_msg.id, jsonb_build_object('kind', p_msg.kind, 'reason', p_msg.reason));
END
$$;

-- Records Meta's answer to a send. p_retry: Meta surely did not take it and it may work later.
CREATE FUNCTION app.whatsapp_finish(
  p_message_id uuid, p_provider_message_id text, p_reason text, p_retry boolean
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_msg public.whatsapp_messages;
  v_ctx uuid := app.current_clinic_id();
BEGIN
  SELECT * INTO v_msg FROM public.whatsapp_messages m WHERE m.id = p_message_id FOR UPDATE;
  -- A signed-in request finishes only its own clinic's messages; the sender has no clinic.
  IF v_msg.id IS NULL OR v_msg.clinic_id IS DISTINCT FROM coalesce(v_ctx, v_msg.clinic_id)
     OR (v_ctx IS NULL AND session_user = 'clinic_app') THEN
    RETURN NULL;
  END IF;
  IF v_msg.status <> 'sending' THEN
    -- Meta's callback was faster.
    UPDATE public.whatsapp_messages m SET provider_message_id = coalesce(m.provider_message_id, p_provider_message_id)
     WHERE m.id = v_msg.id;
    RETURN v_msg.status;
  END IF;
  IF p_reason IS NULL THEN
    UPDATE public.whatsapp_messages m
       SET status = 'sent', sent_at = now(), provider_message_id = p_provider_message_id, updated_at = now()
     WHERE m.id = v_msg.id RETURNING * INTO v_msg;
    PERFORM app.whatsapp_tell_dock(v_msg, true);
  ELSIF p_retry AND v_msg.kind <> 'rx_ready' AND v_msg.attempts < 4 THEN
    UPDATE public.whatsapp_messages m
       SET status = 'waiting', next_attempt_at = now() + make_interval(mins => 5 * (2 ^ v_msg.attempts)::integer),
           updated_at = now()
     WHERE m.id = v_msg.id RETURNING * INTO v_msg;
  ELSE
    UPDATE public.whatsapp_messages m SET status = 'failed', reason = p_reason, updated_at = now()
     WHERE m.id = v_msg.id RETURNING * INTO v_msg;
    PERFORM app.whatsapp_tell_dock(v_msg, false);
  END IF;
  RETURN v_msg.status;
END
$$;

-- Meta's callback. The API has checked its signature. Unknown ids change nothing.
CREATE FUNCTION app.whatsapp_status(
  p_message_id uuid, p_provider_message_id text, p_status text, p_reason text, p_provider_user_id text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_msg public.whatsapp_messages;
  v_before text;
  v_rank CONSTANT text[] := ARRAY['waiting', 'sending', 'sent', 'delivered', 'read'];
BEGIN
  IF p_status NOT IN ('sent', 'delivered', 'read', 'failed') THEN RETURN false; END IF;
  -- Our own id comes back with the callback; it finds the row even before the send has answered.
  SELECT * INTO v_msg FROM public.whatsapp_messages m
   WHERE (m.provider_message_id = p_provider_message_id
          OR (m.id = p_message_id AND m.provider_message_id IS NULL))
   LIMIT 1 FOR UPDATE;
  IF v_msg.id IS NULL OR v_msg.status = 'waiting' THEN RETURN false; END IF;
  v_before := v_msg.status;

  IF p_status = 'failed' THEN
    IF v_before NOT IN ('sending', 'sent') THEN RETURN false; END IF;
  ELSIF v_before = 'failed' THEN
    -- Only an unknown outcome can turn out well.
    IF v_msg.reason <> 'unknown' THEN RETURN false; END IF;
  ELSIF array_position(v_rank, p_status) <= array_position(v_rank, v_before) THEN
    RETURN false;
  END IF;

  UPDATE public.whatsapp_messages m
     SET status = p_status,
         reason = CASE WHEN p_status = 'failed' THEN coalesce(p_reason, 'meta_error') END,
         provider_message_id = coalesce(m.provider_message_id, p_provider_message_id),
         provider_user_id = coalesce(p_provider_user_id, m.provider_user_id),
         sent_at = coalesce(m.sent_at, now()), updated_at = now()
   WHERE m.id = v_msg.id RETURNING * INTO v_msg;
  IF p_status = 'failed' THEN
    PERFORM app.whatsapp_tell_dock(v_msg, false);
  ELSIF v_before IN ('sending', 'failed') THEN
    PERFORM app.whatsapp_tell_dock(v_msg, true);
  END IF;
  RETURN true;
END
$$;

-- A reply of STOP (p_stop) or START, written at p_at. Only for people a clinic here knows; anything
-- else is ignored. A START that is older than the last STOP (a late repeat) changes nothing.
CREATE FUNCTION app.whatsapp_reply(
  p_phone text, p_provider_user_id text, p_stop boolean, p_at timestamptz
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_phones text[];
  v_count integer;
BEGIN
  SELECT array_agg(DISTINCT x.phone) INTO v_phones FROM (
    SELECT p.phone FROM public.patients p WHERE p.phone = p_phone
    UNION
    SELECT p.phone FROM public.whatsapp_messages m
      JOIN public.patients p ON p.clinic_id = m.clinic_id AND p.id = m.patient_id
     WHERE m.provider_user_id = p_provider_user_id
  ) x;
  IF v_phones IS NULL THEN RETURN false; END IF;
  IF p_stop THEN
    INSERT INTO public.whatsapp_opt_outs AS o (phone, opted_out_at)
    SELECT unnest(v_phones), p_at
    ON CONFLICT (phone) DO UPDATE SET opted_out_at = greatest(o.opted_out_at, EXCLUDED.opted_out_at);
  ELSE
    DELETE FROM public.whatsapp_opt_outs o WHERE o.phone = ANY (v_phones) AND o.opted_out_at < p_at;
  END IF;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count > 0;
END
$$;

REVOKE ALL ON FUNCTION
  app.whatsapp_block_reason(uuid, uuid),
  app.whatsapp_add(text, uuid, uuid, text, jsonb, text),
  app.whatsapp_sync(jsonb),
  app.whatsapp_plan(),
  app.whatsapp_claim(),
  app.whatsapp_tell_dock(public.whatsapp_messages, boolean),
  app.whatsapp_finish(uuid, text, text, boolean),
  app.whatsapp_status(uuid, text, text, text, text),
  app.whatsapp_reply(text, text, boolean, timestamptz)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.whatsapp_add(text, uuid, uuid, text, jsonb, text),
  app.whatsapp_finish(uuid, text, text, boolean),
  app.whatsapp_status(uuid, text, text, text, text),
  app.whatsapp_reply(text, text, boolean, timestamptz)
TO clinic_app;
-- The every-minute job already logs in as this role (T-020). It gains the one number it is about
-- to message, and still can't read any table with patients in it.
GRANT USAGE ON SCHEMA app TO clinic_storage_sweeper;
GRANT EXECUTE ON FUNCTION
  app.whatsapp_sync(jsonb),
  app.whatsapp_plan(),
  app.whatsapp_claim(),
  app.whatsapp_finish(uuid, text, text, boolean)
TO clinic_storage_sweeper;
