-- T-046 · patient 0015: narrow SECURITY DEFINER helpers for public C5 online appointment booking.
-- Runs as clinic_security (non-superuser safe per L-042). Only operates when
-- app.dock_enabled(clinic_id, 'appointments') is true. Lists open doctor slots for the next 7 IST
-- days with ZERO patient PII, and atomically creates a public_web booking guarded by an advisory
-- transaction lock + the dock table's partial UNIQUE index against double-booking.
--
-- Migration order note: migratePatient runs patient/NNNN_*.sql BEFORE docks/<id>/db/migrations.
-- Therefore these clinic_security entrypoints delegate table reads/writes to narrow helpers
-- (`public.dk_appointments_public_slots` and `public.dk_appointments_insert_public_booking`)
-- created in docks/appointments/db/migrations/0001_init.sql and granted ONLY to clinic_security.

CREATE FUNCTION app.public_appointments_assert_enabled(p_clinic_id uuid)
RETURNS void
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
  IF p_clinic_id IS NULL OR NOT app.dock_enabled(p_clinic_id, 'appointments') THEN
    RAISE EXCEPTION 'appointments dock is not enabled' USING ERRCODE = '42501';
  END IF;
END
$$;

-- Lists open doctor slots for the next p_days (default 7, max 30) IST days. Zero patient PII.
CREATE FUNCTION app.public_appointments_list_slots(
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
  v_days integer := coalesce(p_days, 7);
BEGIN
  PERFORM app.public_appointments_assert_enabled(p_clinic_id);
  IF v_days < 1 OR v_days > 30 THEN
    RAISE EXCEPTION 'days must be between 1 and 30' USING ERRCODE = '22023';
  END IF;
  IF to_regprocedure('public.dk_appointments_public_slots(uuid,integer)') IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY EXECUTE
    'SELECT doctor_id, doctor_name, specialty, slot_date, slot_time, duration_mins
       FROM public.dk_appointments_public_slots($1, $2)'
    USING p_clinic_id, v_days;
END
$$;

-- Atomically books a public_web appointment slot for the next 7 IST days without double-booking.
-- Writes a zero-PII audit_logs entry and returns only the booking metadata (never other patients).
CREATE FUNCTION app.public_appointments_create_booking(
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
  slot_date      date,
  slot_time      time,
  duration_mins  integer,
  status         text
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_today_ist     date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_lock_key      text;
  v_clean_name    text := left(btrim(coalesce(p_patient_name, '')), 120);
  v_clean_reason  text := nullif(left(btrim(coalesce(p_reason, '')), 200), '');
  v_booking_id    uuid;
  v_doctor_id     uuid;
  v_doctor_name   text;
  v_duration      integer;
  v_status        text;
BEGIN
  PERFORM app.public_appointments_assert_enabled(p_clinic_id);

  IF p_slot_date IS NULL OR p_slot_date < v_today_ist OR p_slot_date > (v_today_ist + 6) THEN
    RAISE EXCEPTION 'slot_date must be within the next 7 IST days' USING ERRCODE = '22023';
  END IF;
  IF p_slot_time IS NULL THEN
    RAISE EXCEPTION 'slot_time is required' USING ERRCODE = '22023';
  END IF;
  IF p_slot_date = v_today_ist AND p_slot_time <= (now() AT TIME ZONE 'Asia/Kolkata')::time THEN
    RAISE EXCEPTION 'requested slot is in the past' USING ERRCODE = '22023';
  END IF;
  IF p_patient_phone IS NULL OR p_patient_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'valid E.164 phone is required' USING ERRCODE = '22023';
  END IF;
  IF v_clean_name = '' THEN
    RAISE EXCEPTION 'patient_name is required' USING ERRCODE = '22023';
  END IF;
  IF to_regprocedure('public.dk_appointments_insert_public_booking(uuid,uuid,date,time,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'appointments dock is not installed' USING ERRCODE = '42501';
  END IF;

  -- Serialize concurrent bookings for the exact same (clinic, doctor, date, time) slot.
  v_lock_key := p_clinic_id::text || ':appt:' || coalesce(p_doctor_id::text, 'any')
                || ':' || p_slot_date::text || ':' || p_slot_time::text;
  PERFORM pg_advisory_xact_lock(hashtext(v_lock_key));

  EXECUTE
    'SELECT booking_id, doctor_id, doctor_name, duration_mins, status
       FROM public.dk_appointments_insert_public_booking($1, $2, $3, $4, $5, $6, $7)'
    INTO v_booking_id, v_doctor_id, v_doctor_name, v_duration, v_status
    USING p_clinic_id, p_doctor_id, p_slot_date, p_slot_time, v_clean_name, p_patient_phone, v_clean_reason;

  INSERT INTO public.audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (
    p_clinic_id,
    NULL,
    'appointment.public_booked',
    'appointment',
    v_booking_id,
    jsonb_build_object(
      'slot_date', p_slot_date::text,
      'slot_time', to_char(p_slot_time, 'HH24:MI'),
      'source', 'public_web'
    )
  );

  booking_id := v_booking_id;
  doctor_id := v_doctor_id;
  doctor_name := v_doctor_name;
  slot_date := p_slot_date;
  slot_time := p_slot_time;
  duration_mins := v_duration;
  status := v_status;
  RETURN NEXT;
END
$$;

ALTER FUNCTION app.public_appointments_assert_enabled(uuid) OWNER TO clinic_security;
ALTER FUNCTION app.public_appointments_list_slots(uuid, integer) OWNER TO clinic_security;
ALTER FUNCTION app.public_appointments_create_booking(uuid, uuid, date, time, text, text, text) OWNER TO clinic_security;

REVOKE ALL ON FUNCTION app.public_appointments_assert_enabled(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.public_appointments_list_slots(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.public_appointments_create_booking(uuid, uuid, date, time, text, text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.public_appointments_assert_enabled(uuid) TO clinic_security;
GRANT EXECUTE ON FUNCTION app.public_appointments_list_slots(uuid, integer) TO clinic_app;
GRANT EXECUTE ON FUNCTION app.public_appointments_create_booking(uuid, uuid, date, time, text, text, text) TO clinic_app;
