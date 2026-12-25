-- Dock vitals-panel: SYNTHETIC seed for the two seed clinics (patient DB). Idempotent. No real data, ever.
INSERT INTO dk_vitals_panel_entries (
  clinic_id,
  patient_id,
  bp_sys,
  bp_dia,
  temp_f,
  weight_kg,
  pulse,
  spo2,
  height_cm,
  recorded_at
)
SELECT p.clinic_id,
       p.id,
       v.bp_sys,
       v.bp_dia,
       v.temp_f,
       v.weight_kg,
       v.pulse,
       v.spo2,
       v.height_cm,
       now() - (v.days_ago || ' days')::interval
  FROM patients p
  CROSS JOIN (
    VALUES
      (14, 128, 84, 99.4, 62.5, 82, 98, 168.0),
      (7,  124, 80, 98.8, 62.2, 78, 99, 168.0),
      (1,  118, 76, 98.4, 62.0, 74, 99, 168.0)
  ) AS v(days_ago, bp_sys, bp_dia, temp_f, weight_kg, pulse, spo2, height_cm)
 WHERE p.clinic_id IN ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1')
   AND p.id = (
     SELECT p2.id
       FROM patients p2
      WHERE p2.clinic_id = p.clinic_id
      ORDER BY p2.created_at ASC, p2.id ASC
      LIMIT 1
   )
   AND NOT EXISTS (
     SELECT 1 FROM dk_vitals_panel_entries e WHERE e.clinic_id = p.clinic_id
   );
