-- T-053 · appointments 0002: what the WhatsApp sender (patient 0023) asks this dock.
-- No app role may call these: only the sender's own functions do, as the migration owner.

-- Due: tomorrow's appointments, and today's that are more than an hour away. Not when it was booked
-- today. A booking without a patient record (online booking) has no consent, so it gets none.
CREATE FUNCTION public.dk_appointments_due()
RETURNS TABLE (clinic_id uuid, entity_id uuid, patient_id uuid, details jsonb)
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT b.clinic_id, b.id, b.patient_id,
         jsonb_build_object('date', b.slot_date, 'time', to_char(b.slot_time, 'HH24:MI'))
    FROM public.dk_appointments_bookings b
   WHERE b.status = 'booked' AND b.patient_id IS NOT NULL
     AND b.slot_date <= (now() AT TIME ZONE 'Asia/Kolkata')::date + 1
     AND b.slot_date + b.slot_time > (now() AT TIME ZONE 'Asia/Kolkata') + interval '1 hour'
     AND (b.created_at AT TIME ZONE 'Asia/Kolkata')::date < (now() AT TIME ZONE 'Asia/Kolkata')::date
$$;

CREATE FUNCTION public.dk_appointments_open(p_clinic_id uuid, p_id uuid, p_details jsonb) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT 1 FROM public.dk_appointments_bookings b
                  WHERE b.clinic_id = p_clinic_id AND b.id = p_id AND b.status = 'booked'
                    AND b.slot_date::text = p_details ->> 'date'
                    AND to_char(b.slot_time, 'HH24:MI') = p_details ->> 'time'
                    AND b.slot_date + b.slot_time > (now() AT TIME ZONE 'Asia/Kolkata'))
$$;

CREATE FUNCTION public.dk_appointments_set_sent(p_clinic_id uuid, p_id uuid, p_details jsonb, p_sent boolean) RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $$
  UPDATE public.dk_appointments_bookings b
     SET reminder_sent_at = CASE WHEN p_sent THEN now() END
   WHERE b.clinic_id = p_clinic_id AND b.id = p_id AND b.slot_date::text = p_details ->> 'date'
$$;

REVOKE ALL ON FUNCTION
  public.dk_appointments_due(),
  public.dk_appointments_open(uuid, uuid, jsonb),
  public.dk_appointments_set_sent(uuid, uuid, jsonb, boolean)
FROM PUBLIC;
