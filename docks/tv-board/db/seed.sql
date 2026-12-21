-- Dock tv-board: SYNTHETIC seed for the two seed clinics (patient DB). Idempotent. No real data, ever.
INSERT INTO dk_tv_board_devices (
  clinic_id,
  device_code,
  label,
  cabin_label,
  clinic_name,
  clinic_slug,
  doctor_display,
  show_patient_name,
  show_qr_footer,
  created_by
)
SELECT
  c.clinic_id,
  'tv-' || replace(c.clinic_id::text, '-', '') || '-demo0001',
  'Main Waiting TV',
  'Cabin 1',
  CASE
    WHEN c.clinic_id = '00000000-0000-4000-8000-0000000000a1' THEN 'Arogya Care Clinic'
    ELSE 'Sunrise Health Clinic'
  END,
  CASE
    WHEN c.clinic_id = '00000000-0000-4000-8000-0000000000a1' THEN 'arogya-care-clinic'
    ELSE 'sunrise-health-clinic'
  END,
  CASE
    WHEN c.clinic_id = '00000000-0000-4000-8000-0000000000a1' THEN 'Dr. Ananya Sharma'
    ELSE 'Dr. Vikram Mehta'
  END,
  false,
  true,
  '00000000-0000-4000-8000-000000000001'::uuid
FROM clinic_mirror c
WHERE c.clinic_id IN ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1')
  AND NOT EXISTS (SELECT 1 FROM dk_tv_board_devices d WHERE d.clinic_id = c.clinic_id);
