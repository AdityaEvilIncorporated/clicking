export type SettingsTab =
  'letterhead' | 'clinic' | 'doctor' | 'team' | 'features' | 'consent' | 'audit' | 'privacy';

export const SECTIONS: readonly { id: SettingsTab; label: string }[] = [
  { id: 'letterhead', label: 'Letterhead' },
  { id: 'clinic', label: 'Clinic' },
  { id: 'doctor', label: 'Doctor and signature' },
  { id: 'team', label: 'Team' },
  { id: 'features', label: 'Features and plan' },
  { id: 'consent', label: 'Consent card' },
  { id: 'audit', label: 'Activity log' },
  { id: 'privacy', label: 'Data and privacy' },
];
