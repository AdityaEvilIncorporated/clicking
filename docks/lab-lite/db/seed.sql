-- Dock lab-lite: SYNTHETIC seed for the two seed clinics (patient DB). Idempotent. No real data, ever.
-- Made-up tests, prices and range text: not medical facts and not a price list.
INSERT INTO dk_lab_lite_tests (clinic_id, name, sample_type, unit, reference_range, price_paise)
SELECT c.clinic_id, t.name, t.sample_type, t.unit, t.reference_range, t.price_paise
  FROM clinic_mirror c
 CROSS JOIN (VALUES
   ('Sample test A', 'Blood', 'units', 'Example range text', 10000),
   ('Sample test B', 'Urine', NULL, NULL, 20000)
 ) AS t (name, sample_type, unit, reference_range, price_paise)
 WHERE c.clinic_id IN ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1')
   AND NOT EXISTS (SELECT 1 FROM dk_lab_lite_tests x WHERE x.clinic_id = c.clinic_id);
