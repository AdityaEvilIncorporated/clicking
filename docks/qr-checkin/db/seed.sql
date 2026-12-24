-- Dock qr-checkin: SYNTHETIC seed for the two seed clinics (patient DB). Idempotent. No real data, ever.
-- One unverified request per clinic, waiting for reception.
INSERT INTO dk_qr_checkin_submissions (
  clinic_id, phone, full_name, age_years, sex, symptom_chip,
  consent_whatsapp, consent_ambient, language, notice_version, token_number
)
SELECT m.clinic_id, '+919000000199', 'Test Walk-in', 35, 'female', 'Fever', true, false, 'en',
       app.consent_notice_version(), 1
  FROM clinic_mirror m
 WHERE m.clinic_id IN ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1')
   AND NOT EXISTS (
     SELECT 1 FROM dk_qr_checkin_submissions s WHERE s.clinic_id = m.clinic_id
   );
