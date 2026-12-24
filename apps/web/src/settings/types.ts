export type SettingsTab =
  | 'letterhead'
  | 'clinic'
  | 'doctor'
  | 'team'
  | 'features'
  | 'feature-settings'
  | 'consent'
  | 'audit'
  | 'privacy'
  | 'you'
  | 'sign-in';

export const SECTIONS: readonly { id: SettingsTab; label: string }[] = [
  { id: 'letterhead', label: 'Letterhead' },
  { id: 'clinic', label: 'Clinic' },
  { id: 'doctor', label: 'Doctor and signature' },
  { id: 'team', label: 'Team' },
  { id: 'features', label: 'Features and plan' },
  { id: 'feature-settings', label: 'Feature settings' },
  { id: 'consent', label: 'Consent card' },
  { id: 'audit', label: 'Activity log' },
  { id: 'privacy', label: 'Data and privacy' },
  { id: 'you', label: 'Your name' },
  { id: 'sign-in', label: 'Two-step sign-in' },
];
