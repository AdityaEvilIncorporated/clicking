/** Address under /legal/, content key and the name used in links. */
export const LEGAL_PAGES = [
  { name: 'privacy', key: 'legal.privacy', label: 'Privacy policy' },
  { name: 'terms', key: 'legal.terms', label: 'Terms of service' },
  { name: 'data-processing', key: 'legal.data_processing', label: 'Data processing agreement' },
  {
    name: 'recording-consent',
    key: 'legal.recording_consent',
    label: 'Recording and WhatsApp consent',
  },
  { name: 'refunds', key: 'legal.refunds', label: 'Cancellation and refunds' },
  { name: 'cookies', key: 'legal.cookies', label: 'Cookie notice' },
  { name: 'grievance', key: 'legal.grievance', label: 'Grievance redressal' },
  { name: 'subprocessors', key: 'legal.subprocessors', label: 'Sub-processors' },
] as const;

export type LegalPageInfo = (typeof LEGAL_PAGES)[number];

export const findLegalPage = (name: string) => LEGAL_PAGES.find((p) => p.name === name);
