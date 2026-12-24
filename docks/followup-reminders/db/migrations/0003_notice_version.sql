-- Dock followup-reminders · 0003 (T-138): an agreement to an older notice doesn't count. The rule is
-- app.latest_consent() (patient 0027). Everything else is as in 0002.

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
           coalesce(c.language, 'en'), coalesce(c.agreed, false)
      FROM wanted w
      LEFT JOIN LATERAL app.latest_consent(p_clinic_id, w.patient_id, 'whatsapp_rx') c ON true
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
