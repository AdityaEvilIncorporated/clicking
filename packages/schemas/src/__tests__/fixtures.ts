// Synthetic fixtures only (AGENTS D-004): fake ids, example.test emails, +9100… phones, "Test" names.
export const id = (n: number): string =>
  `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
export const NOW = '2026-12-20T10:00:00+05:30';

export const CLINIC_A = id(1);
export const DOCTOR_USER = id(2);
export const PATIENT_1 = id(3);
export const ENCOUNTER_1 = id(4);
export const RX_1 = id(5);

export const drug = (over: Record<string, unknown> = {}) => ({
  brand: 'Testbrand 650',
  generic_salt: 'Paracetamol 650 mg',
  dose: '1 tablet',
  frequency: 'TDS',
  duration: { value: 3, unit: 'days' },
  route: 'oral',
  instructions: 'after food',
  source_quote: 'testbrand 650 din mein teen baar teen din',
  confidence: 0.96,
  ...over,
});

export const rx = (over: Record<string, unknown> = {}) => ({
  chief_complaints: [
    { text: 'Fever for 3 days', source_quote: 'teen din se bukhar', confidence: 0.95 },
  ],
  diagnosis: [
    {
      text: 'Viral fever',
      certainty: 'provisional',
      source_quote: 'viral lag raha hai',
      confidence: 0.9,
    },
  ],
  investigations: [{ name: 'CBC', source_quote: 'ek CBC kara lena' }],
  advice: [{ text: 'Plenty of fluids', source_quote: null }],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: { after_days: 3, condition: 'if fever persists', source_quote: null },
  audio_quality: 'ok',
  medications: [drug()],
  ...over,
});

/** Copy of `obj` without `key`, to test that a required key cannot be left out. */
export const omit = (obj: Record<string, unknown>, key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key));
