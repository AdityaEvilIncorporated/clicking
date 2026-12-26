-- Dock followup-reminders · 0005 (T-160): follow-up reason, auto-return tracking, call outcomes,
-- explicit due_date ingestion, and sent-reminder contact attempt tracking.
-- Applied to every PATIENT DB. Keeps existing RLS policies unchanged.

ALTER TABLE public.dk_followup_reminders_items
  ADD COLUMN reason text CHECK (reason IS NULL OR char_length(reason) <= 160),
  ADD COLUMN returned_encounter_id uuid,
  ADD COLUMN returned_at timestamptz,
  ADD COLUMN contact_attempts integer NOT NULL DEFAULT 0 CHECK (contact_attempts >= 0),
  ADD COLUMN last_contacted_at timestamptz,
  ADD COLUMN last_outcome text CHECK (
    last_outcome IS NULL
    OR last_outcome IN ('no_answer', 'will_visit', 'rescheduled', 'visited_elsewhere', 'declined')
  ),
  ADD CONSTRAINT dk_followup_reminders_items_returned_enc_fk
    FOREIGN KEY (clinic_id, returned_encounter_id) REFERENCES public.encounters (clinic_id, id);

CREATE INDEX dk_followup_reminders_items_clinic_open_due_idx
  ON public.dk_followup_reminders_items (clinic_id, due_date ASC)
  WHERE status IN ('pending', 'sent');

-- Fills follow-ups from approved prescriptions (both after_days and explicit ISO due_date/date),
-- captures the internal follow-up reason (never written to audit logs), and auto-completes open
-- reminders when the patient returns near the date or after it (cancelled and skipped visits don't count).
CREATE OR REPLACE FUNCTION public.dk_followup_reminders_ingest(p_clinic_id uuid) RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_added integer;
BEGIN
  UPDATE public.dk_followup_reminders_items i SET status = 'dismissed'
   WHERE i.clinic_id = p_clinic_id AND i.status = 'pending' AND i.prescription_id IS NOT NULL
     AND i.due_date >= v_today
     AND EXISTS (SELECT 1 FROM public.prescriptions old
                   JOIN public.prescriptions newer
                     ON newer.clinic_id = old.clinic_id AND newer.encounter_id = old.encounter_id
                    AND newer.version > old.version AND newer.status = 'approved'
                  WHERE old.clinic_id = p_clinic_id AND old.id = i.prescription_id);

  WITH latest AS (
    SELECT DISTINCT ON (rx.encounter_id) rx.id, rx.encounter_id, rx.structured_rx, rx.approved_at
      FROM public.prescriptions rx
     WHERE rx.clinic_id = p_clinic_id AND rx.status = 'approved'
       AND rx.approved_at > now() - interval '366 days'
     ORDER BY rx.encounter_id, rx.version DESC
  ), parsed AS (
    SELECT l.id,
           l.encounter_id,
           e.patient_id,
           nullif(left(btrim(coalesce(l.structured_rx #>> '{follow_up,condition}', '')), 160), '') AS reason,
           coalesce(
             nullif(btrim(coalesce(l.structured_rx #>> '{follow_up,due_date}', '')), ''),
             nullif(btrim(coalesce(l.structured_rx #>> '{follow_up,date}', '')), '')
           ) AS raw_due_date,
           l.structured_rx #>> '{follow_up,after_days}' AS raw_after_days,
           l.approved_at
      FROM latest l
      JOIN public.encounters e ON e.clinic_id = p_clinic_id AND e.id = l.encounter_id
  ), wanted AS (
    SELECT p.id,
           p.encounter_id,
           p.patient_id,
           p.reason,
           CASE
             WHEN p.raw_due_date ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
              AND (
                substring(p.raw_due_date, 6, 2)::int NOT IN (2, 4, 6, 9, 11)
                OR (substring(p.raw_due_date, 6, 2)::int IN (4, 6, 9, 11) AND substring(p.raw_due_date, 9, 2)::int <= 30)
                OR (
                  substring(p.raw_due_date, 6, 2)::int = 2
                  AND substring(p.raw_due_date, 9, 2)::int <= CASE
                    WHEN (substring(p.raw_due_date, 1, 4)::int % 4 = 0 AND substring(p.raw_due_date, 1, 4)::int % 100 <> 0)
                      OR (substring(p.raw_due_date, 1, 4)::int % 400 = 0)
                    THEN 29
                    ELSE 28
                  END
                )
              )
             THEN to_date(p.raw_due_date, 'YYYY-MM-DD')
             WHEN p.raw_after_days ~ '^[1-9][0-9]{0,2}$'
              AND p.raw_after_days::integer <= 365
             THEN (p.approved_at AT TIME ZONE 'Asia/Kolkata')::date + p.raw_after_days::integer
             ELSE NULL
           END AS due_date
      FROM parsed p
  ), added AS (
    INSERT INTO public.dk_followup_reminders_items
      (clinic_id, patient_id, encounter_id, prescription_id, due_date, language, consent_granted, reason)
    SELECT p_clinic_id, w.patient_id, w.encounter_id, w.id, w.due_date,
           coalesce(c.language, 'en'), coalesce(c.agreed, false), w.reason
      FROM wanted w
      LEFT JOIN LATERAL app.latest_consent(p_clinic_id, w.patient_id, 'whatsapp_rx') c ON true
     -- A week back, so a list that was never filled doesn't start with a year of old visits.
     WHERE w.due_date IS NOT NULL
       AND w.due_date >= v_today - 7
       AND NOT EXISTS (SELECT 1 FROM public.dk_followup_reminders_items x
                        WHERE x.clinic_id = p_clinic_id AND x.prescription_id = w.id)
    ON CONFLICT (clinic_id, prescription_id) WHERE prescription_id IS NOT NULL DO NOTHING
    RETURNING id, prescription_id, due_date
  )
  INSERT INTO public.audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
  SELECT p_clinic_id, app.current_user_id(), 'followup_reminder.enqueued', 'prescription', a.prescription_id,
         jsonb_build_object('reminder_id', a.id, 'due_date', a.due_date)
    FROM added a;
  GET DIAGNOSTICS v_added = ROW_COUNT;

  -- A visit that was cancelled or skipped after all is no return: the reminder is open again.
  UPDATE public.dk_followup_reminders_items i
     SET status = CASE WHEN i.sent_at IS NULL THEN 'pending' ELSE 'sent' END,
         returned_encounter_id = NULL,
         returned_at = NULL
    FROM public.encounters e
   WHERE i.clinic_id = p_clinic_id AND i.status = 'completed'
     AND e.clinic_id = i.clinic_id AND e.id = i.returned_encounter_id
     AND e.status IN ('cancelled', 'skipped');

  -- Close out open reminders when the patient has returned for a later visit (zero-PII audit log).
  -- Not for a visit more than a week before the date: a cold in week one is not the three-month check.
  WITH returned AS (
    UPDATE public.dk_followup_reminders_items i
       SET status = 'completed',
           returned_encounter_id = next_enc.id,
           returned_at = next_enc.created_at
      FROM (
        SELECT i2.id AS item_id, e2.id, e2.created_at
          FROM public.dk_followup_reminders_items i2
          LEFT JOIN public.prescriptions rx
            ON rx.clinic_id = i2.clinic_id AND rx.id = i2.prescription_id
          CROSS JOIN LATERAL (
            SELECT e.id, e.created_at
              FROM public.encounters e
             WHERE e.clinic_id = i2.clinic_id
               AND e.patient_id = i2.patient_id
               AND e.id IS DISTINCT FROM i2.encounter_id
               AND e.status NOT IN ('cancelled', 'skipped')
               AND e.created_at > coalesce(rx.approved_at, i2.created_at)
               AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date >= i2.due_date - 7
             ORDER BY e.created_at ASC
             LIMIT 1
          ) e2
         WHERE i2.clinic_id = p_clinic_id
           AND i2.status IN ('pending', 'sent')
      ) next_enc
     WHERE i.clinic_id = p_clinic_id
       AND i.id = next_enc.item_id
       AND i.status IN ('pending', 'sent')
    RETURNING i.id, i.returned_encounter_id
  )
  INSERT INTO public.audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
  SELECT p_clinic_id, app.current_user_id(), 'followup_reminder.returned', 'followup_reminder', r.id,
         jsonb_build_object('returned_encounter_id', r.returned_encounter_id)
    FROM returned r;

  RETURN v_added;
END
$$;

-- Track automatic WhatsApp send attempts on the reminder row.
CREATE OR REPLACE FUNCTION public.dk_followup_reminders_set_sent(
  p_clinic_id uuid,
  p_id uuid,
  p_details jsonb,
  p_sent boolean
) RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $$
  UPDATE public.dk_followup_reminders_items i
     SET status = CASE WHEN p_sent THEN 'sent' ELSE 'pending' END,
         channel = CASE WHEN p_sent THEN 'meta_cloud' ELSE 'wa_me' END,
         sent_at = CASE WHEN p_sent THEN now() END,
         sent_by = NULL,
         contact_attempts = CASE WHEN p_sent THEN i.contact_attempts + 1 ELSE i.contact_attempts END,
         last_contacted_at = CASE WHEN p_sent THEN now() ELSE i.last_contacted_at END
   WHERE i.clinic_id = p_clinic_id AND i.id = p_id AND i.due_date::text = p_details ->> 'date'
     AND CASE WHEN p_sent THEN i.status = 'pending' ELSE i.status = 'sent' AND i.channel = 'meta_cloud' END
$$;
