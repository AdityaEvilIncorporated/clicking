-- Dock specialty-packs: SYNTHETIC seed for the two seed clinics (patient DB). Idempotent. No real data, ever.
INSERT INTO dk_specialty_packs_items (clinic_id, title)
SELECT c.clinic_id, 'Example item'
  FROM clinic_mirror c
 WHERE c.clinic_id IN ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1')
   AND NOT EXISTS (SELECT 1 FROM dk_specialty_packs_items i WHERE i.clinic_id = c.clinic_id);
