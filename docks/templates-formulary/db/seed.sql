-- Dock templates-formulary: SYNTHETIC seed for the two seed clinics (patient DB). Idempotent. No real data, ever.
INSERT INTO dk_templates_formulary_templates (
  clinic_id,
  name,
  tag,
  chief_complaints,
  diagnosis,
  advice,
  medications,
  follow_up,
  use_count
)
SELECT c.clinic_id,
       v.name,
       v.tag,
       v.chief_complaints::jsonb,
       v.diagnosis::jsonb,
       v.advice::jsonb,
       v.medications::jsonb,
       v.follow_up::jsonb,
       v.use_count
  FROM clinic_mirror c
  CROSS JOIN (
    VALUES
      (
        'Viral Fever',
        'General',
        '["Fever","Body ache"]',
        '["Viral Fever"]',
        '["Steam & Hydration","Rest and monitor temperature"]',
        '[{"brand":"Dolo 650","generic_salt":"Paracetamol 650 mg","dose":"1 tablet","frequency":"1-1-1","duration":{"value":5,"unit":"days"},"route":"oral","instructions":"After food"},{"brand":"Pan 40","generic_salt":"Pantoprazole 40 mg","dose":"1 tablet","frequency":"1-0-0","duration":{"value":5,"unit":"days"},"route":"oral","instructions":"Before food"}]',
        '{"after_days":3,"condition":"If fever persists"}',
        18
      ),
      (
        'Acute URTI',
        'ENT',
        '["Sore throat","Runny nose"]',
        '["Acute URTI"]',
        '["Warm saline gargles twice daily","Adequate fluid intake"]',
        '[{"brand":"Azee 500","generic_salt":"Azithromycin 500 mg","dose":"1 tablet","frequency":"1-0-0","duration":{"value":3,"unit":"days"},"route":"oral","instructions":"After food"},{"brand":"Montair LC","generic_salt":"Montelukast + Levocetirizine","dose":"1 tablet","frequency":"0-0-1","duration":{"value":5,"unit":"days"},"route":"oral","instructions":"At night"}]',
        '{"after_days":5,"condition":"If symptoms worsen"}',
        14
      ),
      (
        'Acute Gastritis',
        'GI',
        '["Epigastric burning","Acidity"]',
        '["Acute Gastritis"]',
        '["Avoid spicy and oily foods","Small frequent meals"]',
        '[{"brand":"Pan-D","generic_salt":"Pantoprazole + Domperidone","dose":"1 capsule","frequency":"1-0-0","duration":{"value":7,"unit":"days"},"route":"oral","instructions":"Before food"},{"brand":"Mucaine Gel","generic_salt":null,"dose":"2 tsp","frequency":"SOS","duration":null,"route":"oral","instructions":"After meals if burning persists"}]',
        '{"after_days":7,"condition":"Review if persistent"}',
        9
      )
  ) AS v(name, tag, chief_complaints, diagnosis, advice, medications, follow_up, use_count)
 WHERE c.clinic_id IN ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1')
   AND NOT EXISTS (
     SELECT 1 FROM dk_templates_formulary_templates t
      WHERE t.clinic_id = c.clinic_id AND t.name = v.name
   );
