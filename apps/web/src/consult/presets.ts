import type { RxDraft } from '@clinic-os/schemas';

type FollowUpValue = NonNullable<RxDraft['follow_up']>;

export const COMPLAINT_SUGGESTIONS = [
  'Fever',
  'Dry cough',
  'Body ache',
  'Cold',
  'Sore throat',
  'Headache',
] as const;

export const FOLLOW_UP_PRESETS: readonly { label: string; value: FollowUpValue }[] = [
  { label: 'After 3 days', value: { after_days: 3, condition: null, source_quote: null } },
  { label: 'After 5 days', value: { after_days: 5, condition: null, source_quote: null } },
  { label: 'After 7 days', value: { after_days: 7, condition: null, source_quote: null } },
  {
    label: 'If symptoms persist',
    value: { after_days: null, condition: 'if symptoms persist', source_quote: null },
  },
];

export interface ConsultTemplate {
  id: string;
  label: string;
  rx: Partial<RxDraft>;
}

export const CONSULT_TEMPLATES: readonly ConsultTemplate[] = [
  {
    id: 'viral-fever',
    label: 'Acute Viral Fever',
    rx: {
      chief_complaints: [
        { text: 'Fever, body ache x 3 days', source_quote: null, confidence: null },
      ],
      diagnosis: [
        {
          text: 'Acute Viral Fever',
          certainty: 'provisional',
          source_quote: null,
          confidence: null,
        },
      ],
      advice: [{ text: 'Steam inhalation, stay hydrated', source_quote: null }],
      follow_up: { after_days: 3, condition: null, source_quote: null },
      medications: [
        {
          brand: 'Dolo 650 Tab',
          generic_salt: 'Paracetamol 650 mg',
          dose: '1 tablet',
          frequency: '1-1-1',
          duration: { value: 3, unit: 'days' },
          route: 'oral',
          instructions: 'after food',
          source_quote: null,
          confidence: null,
        },
      ],
    },
  },
  {
    id: 'urti',
    label: 'Upper Respiratory Tract Infection',
    rx: {
      chief_complaints: [
        { text: 'Cold, sore throat, cough', source_quote: null, confidence: null },
      ],
      diagnosis: [
        { text: 'Acute URTI', certainty: 'provisional', source_quote: null, confidence: null },
      ],
      advice: [{ text: 'Warm saline gargles twice daily', source_quote: null }],
      follow_up: { after_days: 5, condition: null, source_quote: null },
      medications: [
        {
          brand: 'Montair LC Tab',
          generic_salt: 'Montelukast 10 mg + Levocetirizine 5 mg',
          dose: '1 tablet',
          frequency: '0-0-1',
          duration: { value: 5, unit: 'days' },
          route: 'oral',
          instructions: 'after food',
          source_quote: null,
          confidence: null,
        },
      ],
    },
  },
  {
    id: 'gastritis',
    label: 'Acute Gastritis',
    rx: {
      chief_complaints: [
        { text: 'Epigastric burning, nausea', source_quote: null, confidence: null },
      ],
      diagnosis: [
        { text: 'Acute Gastritis', certainty: 'provisional', source_quote: null, confidence: null },
      ],
      advice: [{ text: 'Avoid spicy/oily food, small meals', source_quote: null }],
      follow_up: { after_days: 5, condition: null, source_quote: null },
      medications: [
        {
          brand: 'Pan 40 Tab',
          generic_salt: 'Pantoprazole 40 mg',
          dose: '1 tablet',
          frequency: '1-0-0',
          duration: { value: 7, unit: 'days' },
          route: 'oral',
          instructions: 'before food',
          source_quote: null,
          confidence: null,
        },
      ],
    },
  },
];
