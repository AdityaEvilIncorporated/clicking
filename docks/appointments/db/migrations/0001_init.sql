-- Dock appointments · 0001: doctor schedule windows + booked appointments + internal helpers.
-- Applied to every PATIENT DB (D-024). The catalogue row is in ../catalog.sql (control plane).
-- Dock tables: dk_appointments_*, clinic_id uuid NOT NULL, RLS via app.enable_dock_rls (AGENTS A1.2).

CREATE TABLE dk_appointments_slots (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id           uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  doctor_id           uuid,
  doctor_name         text NOT NULL CHECK (btrim(doctor_name) <> '' AND length(doctor_name) <= 120),
  specialty           text CHECK (specialty IS NULL OR length(btrim(specialty)) <= 120),
  day_of_week         integer NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time          time NOT NULL,
  end_time            time NOT NULL CHECK (end_time > start_time),
  slot_duration_mins  integer NOT NULL DEFAULT 15 CHECK (slot_duration_mins BETWEEN 5 AND 120),
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dk_appointments_slots_clinic_idx
  ON dk_appointments_slots (clinic_id, day_of_week, start_time);

SELECT app.enable_dock_rls('public.dk_appointments_slots', 'appointments');

CREATE TABLE dk_appointments_bookings (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id         uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  patient_id        uuid,
  doctor_id         uuid,
  encounter_id      uuid,
  patient_phone     text NOT NULL CHECK (patient_phone ~ '^\+[1-9][0-9]{7,14}$'),
  patient_name      text NOT NULL CHECK (btrim(patient_name) <> '' AND length(patient_name) <= 120),
  slot_date         date NOT NULL,
  slot_time         time NOT NULL,
  duration_mins     integer NOT NULL DEFAULT 15 CHECK (duration_mins BETWEEN 5 AND 120),
  status            text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'checked_in', 'completed', 'cancelled', 'no_show')),
  reason            text CHECK (reason IS NULL OR length(btrim(reason)) <= 200),
  source            text NOT NULL DEFAULT 'clinic' CHECK (source IN ('clinic', 'public_web')),
  reminder_sent_at  timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients (clinic_id, id),
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters (clinic_id, id)
);
CREATE INDEX dk_appointments_bookings_clinic_date_idx
  ON dk_appointments_bookings (clinic_id, slot_date, slot_time);
CREATE UNIQUE INDEX dk_appointments_bookings_active_slot_uidx
  ON dk_appointments_bookings (
    clinic_id,
    coalesce(doctor_id, '00000000-0000-0000-0000-000000000000'::uuid),
    slot_date,
    slot_time
  )
  WHERE status IN ('booked', 'checked_in');

SELECT app.enable_dock_rls('public.dk_appointments_bookings', 'appointments');

-- Internal helper called ONLY by clinic_security (patient 0015 app.public_appointments_list_slots)
-- so dk_appointments_* tables keep strictly ['dock_isolation', 'migration_owner'] policies.
-- Returns ONLY open slot times across the next p_days IST days — ZERO patient PII.
CREATE FUNCTION public.dk_appointments_public_slots(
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

-- Internal helper called ONLY by clinic_security (patient 0015 app.public_appointments_create_booking).
-- Validates that the requested slot matches an active schedule window and atomically inserts a
-- public_web booking, relying on the partial UNIQUE index to guarantee zero double-booking.
CREATE FUNCTION public.dk_appointments_insert_public_booking(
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

REVOKE ALL ON FUNCTION public.dk_appointments_public_slots(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dk_appointments_insert_public_booking(uuid, uuid, date, time, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dk_appointments_public_slots(uuid, integer) TO clinic_security;
GRANT EXECUTE ON FUNCTION public.dk_appointments_insert_public_booking(uuid, uuid, date, time, text, text, text) TO clinic_security;
