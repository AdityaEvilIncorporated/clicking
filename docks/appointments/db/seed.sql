-- Dock appointments: SYNTHETIC seed for the two seed clinics (patient DB). Idempotent. No real data, ever.
-- Seed daily morning + evening schedule windows (Mon-Sun) for both seed clinics.
INSERT INTO dk_appointments_slots (
  clinic_id,
  doctor_id,
  doctor_name,
  specialty,
  day_of_week,
  start_time,
  end_time,
  slot_duration_mins,
  is_active
)
SELECT c.clinic_id,
       m.user_id,
       CASE
         WHEN c.clinic_id = '00000000-0000-4000-8000-0000000000a1' THEN 'Dr. Ananya Sharma'
         ELSE 'Dr. Vikram Kulkarni'
       END,
       'General Medicine',
       dow,
       win.start_time,
       win.end_time,
       30,
       true
  FROM clinic_mirror c
  LEFT JOIN LATERAL (
    SELECT cm.user_id
      FROM clinic_members_cache cm
     WHERE cm.clinic_id = c.clinic_id
       AND cm.role IN ('doctor', 'owner')
     ORDER BY CASE WHEN cm.role = 'doctor' THEN 0 ELSE 1 END, cm.user_id ASC
     LIMIT 1
  ) m ON true
  CROSS JOIN generate_series(0, 6) AS dow
  CROSS JOIN (
    VALUES ('10:00'::time, '13:00'::time), ('17:30'::time, '20:00'::time)
  ) AS win(start_time, end_time)
 WHERE c.clinic_id IN ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1')
   AND NOT EXISTS (
     SELECT 1 FROM dk_appointments_slots s WHERE s.clinic_id = c.clinic_id
   );

-- Seed two synthetic bookings per clinic for today (IST) when none exist yet.
INSERT INTO dk_appointments_bookings (
  clinic_id,
  patient_id,
  doctor_id,
  patient_phone,
  patient_name,
  slot_date,
  slot_time,
  duration_mins,
  status,
  reason,
  source,
  reminder_sent_at
)
SELECT s.clinic_id,
       NULL,
       s.doctor_id,
       seed_row.phone,
       seed_row.patient_name,
       (now() AT TIME ZONE 'Asia/Kolkata')::date,
       seed_row.slot_time,
       30,
       seed_row.status,
       seed_row.reason,
       seed_row.source,
       now()
  FROM (
    SELECT DISTINCT ON (sl.clinic_id) sl.clinic_id, sl.doctor_id
      FROM dk_appointments_slots sl
     WHERE sl.clinic_id IN ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1')
     ORDER BY sl.clinic_id, sl.created_at ASC
  ) s
  CROSS JOIN (
    VALUES
      ('+919000000201', 'Ramesh Verma', '10:00'::time, 'booked', 'BP follow-up', 'clinic'),
      ('+919000000202', 'Priya Deshpande', '10:30'::time, 'booked', 'Thyroid review', 'public_web')
  ) AS seed_row(phone, patient_name, slot_time, status, reason, source)
 WHERE NOT EXISTS (
   SELECT 1 FROM dk_appointments_bookings b WHERE b.clinic_id = s.clinic_id
 );
