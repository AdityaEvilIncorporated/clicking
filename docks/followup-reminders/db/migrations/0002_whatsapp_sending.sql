-- T-053 · followup-reminders 0002: what the WhatsApp sender (patient 0023) asks this dock.
-- Plain functions: they run with the rights of the caller. A signed-in member sees only their own
-- clinic (row security); app.whatsapp_plan() and friends run as the migration owner.

-- Puts the follow-ups of approved prescriptions in the list, once each. The rx.approved subscriber
-- did this, but nothing delivers events in production, so the list stayed empty.
-- Only the newest approved version of a visit counts; the reminder of an older one is dropped.
CREATE FUNCTION public.dk_followup_reminders_ingest(p_clinic_id uuid) RETURNS integer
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
  ), wanted AS (
    SELECT l.id, l.encounter_id, e.patient_id,
           (l.approved_at AT TIME ZONE 'Asia/Kolkata')::date
             + (l.structured_rx #>> '{follow_up,after_days}')::integer AS due_date
      FROM latest l
      JOIN public.encounters e ON e.clinic_id = p_clinic_id AND e.id = l.encounter_id
     WHERE l.structured_rx #>> '{follow_up,after_days}' ~ '^[1-9][0-9]{0,2}$'
  ), added AS (
    INSERT INTO public.dk_followup_reminders_items
      (clinic_id, patient_id, encounter_id, prescription_id, due_date, language, consent_granted)
    SELECT p_clinic_id, w.patient_id, w.encounter_id, w.id, w.due_date,
           coalesce(c.language, 'en'), coalesce(c.granted, false)
      FROM wanted w
      LEFT JOIN LATERAL (
        SELECT k.language, k.granted FROM public.consents k
         WHERE k.clinic_id = p_clinic_id AND k.patient_id = w.patient_id AND k.purpose = 'whatsapp_rx'
         ORDER BY k.recorded_at DESC, k.id DESC LIMIT 1
      ) c ON true
     -- A week back, so a list that was never filled doesn't start with a year of old visits.
     WHERE w.due_date >= v_today - 7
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
  RETURN v_added;
END
$$;

-- Due: the visit is tomorrow, or today. Not when the reminder was made today (the patient has only
-- just left), and not when the patient has been back since.
CREATE FUNCTION public.dk_followup_reminders_due()
RETURNS TABLE (clinic_id uuid, entity_id uuid, patient_id uuid, details jsonb)
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT i.clinic_id, i.id, i.patient_id, jsonb_build_object('date', i.due_date)
    FROM public.dk_followup_reminders_items i
    LEFT JOIN public.prescriptions rx ON rx.id = i.prescription_id
    CROSS JOIN LATERAL (SELECT coalesce(rx.approved_at, i.created_at) AS made_at) b
   WHERE i.status = 'pending'
     AND i.due_date BETWEEN (now() AT TIME ZONE 'Asia/Kolkata')::date
                        AND (now() AT TIME ZONE 'Asia/Kolkata')::date + 1
     AND (b.made_at AT TIME ZONE 'Asia/Kolkata')::date < (now() AT TIME ZONE 'Asia/Kolkata')::date
     AND NOT EXISTS (SELECT 1 FROM public.encounters e
                      WHERE e.clinic_id = i.clinic_id AND e.patient_id = i.patient_id
                        AND e.created_at > b.made_at)
$$;

CREATE FUNCTION public.dk_followup_reminders_open(p_clinic_id uuid, p_id uuid, p_details jsonb) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT 1 FROM public.dk_followup_reminders_items i
                  WHERE i.clinic_id = p_clinic_id AND i.id = p_id AND i.status = 'pending'
                    AND i.due_date::text = p_details ->> 'date')
$$;

-- Sent: move it to the Sent list. Not sent after all: open it again, unless staff changed it.
CREATE FUNCTION public.dk_followup_reminders_set_sent(p_clinic_id uuid, p_id uuid, p_details jsonb, p_sent boolean) RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $$
  UPDATE public.dk_followup_reminders_items i
     SET status = CASE WHEN p_sent THEN 'sent' ELSE 'pending' END,
         channel = CASE WHEN p_sent THEN 'meta_cloud' ELSE 'wa_me' END,
         sent_at = CASE WHEN p_sent THEN now() END,
         sent_by = NULL
   WHERE i.clinic_id = p_clinic_id AND i.id = p_id AND i.due_date::text = p_details ->> 'date'
     AND CASE WHEN p_sent THEN i.status = 'pending' ELSE i.status = 'sent' AND i.channel = 'meta_cloud' END
$$;

REVOKE ALL ON FUNCTION
  public.dk_followup_reminders_ingest(uuid),
  public.dk_followup_reminders_due(),
  public.dk_followup_reminders_open(uuid, uuid, jsonb),
  public.dk_followup_reminders_set_sent(uuid, uuid, jsonb, boolean)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dk_followup_reminders_ingest(uuid) TO clinic_app;
