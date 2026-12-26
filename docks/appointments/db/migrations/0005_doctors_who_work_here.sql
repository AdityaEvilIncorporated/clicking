-- Dock appointments · 0005 (T-175): online booking offers only doctors who still work here.
-- Both functions are those of 0001 with one more condition: hours saved for a doctor count only
-- while that doctor is an active owner or doctor of the clinic.

CREATE OR REPLACE FUNCTION public.dk_appointments_public_slots(
  p_clinic_id  uuid,
  p_days       integer DEFAULT 7
)
RETURNS TABLE (
  doctor_id      uuid,
  doctor_name    text,
  specialty      text,
  slot_date      date,
  slot_time      time,
  duration_mins  integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_today_ist date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_now_ist   time := (now() AT TIME ZONE 'Asia/Kolkata')::time;
  v_days      integer := greatest(1, least(coalesce(p_days, 7), 30));
BEGIN
  RETURN QUERY
  WITH day_series AS (
    SELECT (v_today_ist + g.offset_day)::date AS d,
           extract(dow FROM (v_today_ist + g.offset_day))::int AS dow
      FROM generate_series(0, v_days - 1) AS g(offset_day)
  ),
  generated AS (
    SELECT s.doctor_id,
           s.doctor_name,
           s.specialty,
           ds.d AS slot_date,
           gs::time AS slot_time,
           s.slot_duration_mins AS duration_mins
      FROM day_series ds
      JOIN public.dk_appointments_slots s
        ON s.clinic_id = p_clinic_id
       AND s.is_active = true
       AND s.day_of_week = ds.dow
       AND (s.doctor_id IS NULL OR EXISTS (
         SELECT 1 FROM public.clinic_members_cache m
          WHERE m.clinic_id = s.clinic_id AND m.user_id = s.doctor_id
            AND m.role IN ('owner', 'doctor')
       ))
      CROSS JOIN LATERAL generate_series(
        ds.d + s.start_time,
        ds.d + (s.end_time - make_interval(mins => s.slot_duration_mins)),
        make_interval(mins => s.slot_duration_mins)
      ) AS gs
  )
  SELECT DISTINCT ON (g.slot_date, g.slot_time, coalesce(g.doctor_id, '00000000-0000-0000-0000-000000000000'::uuid))
         g.doctor_id,
         g.doctor_name,
         g.specialty,
         g.slot_date,
         g.slot_time,
         g.duration_mins
    FROM generated g
   WHERE (g.slot_date > v_today_ist OR g.slot_time > v_now_ist)
     AND NOT EXISTS (
       SELECT 1
         FROM public.dk_appointments_bookings b
        WHERE b.clinic_id = p_clinic_id
          AND b.slot_date = g.slot_date
          AND b.slot_time = g.slot_time
          AND coalesce(b.doctor_id, '00000000-0000-0000-0000-000000000000'::uuid)
              = coalesce(g.doctor_id, '00000000-0000-0000-0000-000000000000'::uuid)
          AND b.status IN ('booked', 'checked_in')
     )
   ORDER BY g.slot_date ASC,
            g.slot_time ASC,
            coalesce(g.doctor_id, '00000000-0000-0000-0000-000000000000'::uuid) ASC;
END
$$;

CREATE OR REPLACE FUNCTION public.dk_appointments_insert_public_booking(
  p_clinic_id      uuid,
  p_doctor_id      uuid,
  p_slot_date      date,
  p_slot_time      time,
  p_patient_name   text,
  p_patient_phone  text,
  p_reason         text DEFAULT NULL
)
RETURNS TABLE (
  booking_id     uuid,
  doctor_id      uuid,
  doctor_name    text,
  duration_mins  integer,
  status         text
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_dow            integer := extract(dow FROM p_slot_date)::int;
  v_target_doctor  uuid := p_doctor_id;
  v_doctor_name    text;
  v_duration       integer;
  v_booking_id     uuid;
  v_status         text;
BEGIN
  SELECT s.doctor_id, s.doctor_name, s.slot_duration_mins
    INTO v_target_doctor, v_doctor_name, v_duration
    FROM public.dk_appointments_slots s
   WHERE s.clinic_id = p_clinic_id
     AND s.is_active = true
     AND s.day_of_week = v_dow
     AND (s.doctor_id IS NULL OR EXISTS (
       SELECT 1 FROM public.clinic_members_cache m
        WHERE m.clinic_id = s.clinic_id AND m.user_id = s.doctor_id
          AND m.role IN ('owner', 'doctor')
     ))
     AND (
       p_doctor_id IS NULL
       OR coalesce(s.doctor_id, '00000000-0000-0000-0000-000000000000'::uuid)
          = p_doctor_id
     )
     AND p_slot_time >= s.start_time
     AND p_slot_time <= (s.end_time - make_interval(mins => s.slot_duration_mins))::time
     AND mod(
       (extract(epoch FROM (p_slot_time - s.start_time)))::int,
       s.slot_duration_mins * 60
     ) = 0
   ORDER BY s.created_at ASC
   LIMIT 1;

  IF v_doctor_name IS NULL THEN
    RAISE EXCEPTION 'requested slot is not available' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.dk_appointments_bookings (
    clinic_id,
    patient_id,
    doctor_id,
    encounter_id,
    patient_phone,
    patient_name,
    slot_date,
    slot_time,
    duration_mins,
    status,
    reason,
    source
  )
  VALUES (
    p_clinic_id,
    NULL,
    v_target_doctor,
    NULL,
    p_patient_phone,
    left(btrim(p_patient_name), 120),
    p_slot_date,
    p_slot_time,
    v_duration,
    'booked',
    nullif(left(btrim(coalesce(p_reason, '')), 200), ''),
    'public_web'
  )
  RETURNING id, dk_appointments_bookings.status
    INTO v_booking_id, v_status;

  booking_id := v_booking_id;
  doctor_id := v_target_doctor;
  doctor_name := v_doctor_name;
  duration_mins := v_duration;
  status := v_status;
  RETURN NEXT;
END
$$;
