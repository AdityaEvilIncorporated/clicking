-- Dock qr-checkin: SYNTHETIC seed for the two seed clinics (patient DB). Idempotent. No real data, ever.
INSERT INTO dk_qr_checkin_submissions (
  clinic_id,
  encounter_id,
  patient_id,
  phone,
  symptom_chip,
  consent_whatsapp,
  consent_ambient,
  language,
  token_number
)
SELECT e.clinic_id,
       e.id,
       e.patient_id,
       p.phone,
       'Fever',
       true,
       true,
       'en',
       e.token_number
  FROM encounters e
  JOIN patients p ON p.clinic_id = e.clinic_id AND p.id = e.patient_id
 WHERE e.clinic_id IN ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1')
   AND e.id = (
     SELECT e2.id
       FROM encounters e2
      WHERE e2.clinic_id = e.clinic_id
      ORDER BY e2.created_at ASC, e2.id ASC
      LIMIT 1
   )
   AND NOT EXISTS (
     SELECT 1 FROM dk_qr_checkin_submissions s WHERE s.clinic_id = e.clinic_id
   );
