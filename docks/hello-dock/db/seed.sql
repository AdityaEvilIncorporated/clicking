-- Dock hello-dock: SYNTHETIC seed for the two test clinics. Idempotent. No real data, ever.
INSERT INTO dk_hello_dock_items (clinic_id, title)
SELECT c.id, 'Example item'
  FROM clinics c
 WHERE c.slug IN ('test-clinic-alpha', 'test-clinic-beta')
   AND NOT EXISTS (SELECT 1 FROM dk_hello_dock_items i WHERE i.clinic_id = c.id);
