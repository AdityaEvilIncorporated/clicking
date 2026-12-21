import type { Language } from '@clinic-os/schemas';

export interface PrivacyPoint {
  id: 'audio' | 'residency' | 'doctor' | 'rights';
  text: string;
}

export interface PrivacyCopy {
  title: string;
  subtitle: string;
  points: readonly PrivacyPoint[];
  printNotice: string;
  footerBrand: string;
  languageLabel: string;
}

/**
 * Strictly single-language DPDP-aligned clinic privacy copy.
 * Never render both languages simultaneously on the card.
 */
export const PRIVACY_COPY: Record<Language, PrivacyCopy> = {
  en: {
    title: 'Patient Privacy Promise',
    subtitle: 'Your health data rights under India’s DPDP Act.',
    points: [
      {
        id: 'audio',
        text: 'Consultation audio is automatically deleted within 5 minutes.',
      },
      {
        id: 'residency',
        text: 'All health records stay encrypted in India (Mumbai).',
      },
      {
        id: 'doctor',
        text: 'Your doctor always reviews and approves every prescription.',
      },
      {
        id: 'rights',
        text: 'You can withdraw consent or request access to your records at reception anytime.',
      },
    ],
    printNotice: 'Print Desk Notice',
    footerBrand: 'Powered by Clinic OS',
    languageLabel: 'Privacy notice language',
  },
  hi: {
    title: 'रोगी गोपनीयता आश्वासन',
    subtitle: 'भारत के DPDP अधिनियम के तहत आपके स्वास्थ्य डेटा अधिकार।',
    points: [
      {
        id: 'audio',
        text: 'परामर्श ऑडियो 5 मिनट के भीतर स्वतः हटा दिया जाता है।',
      },
      {
        id: 'residency',
        text: 'सभी स्वास्थ्य रिकॉर्ड भारत (मुंबई) में एन्क्रिप्टेड और सुरक्षित रहते हैं।',
      },
      {
        id: 'doctor',
        text: 'आपका डॉक्टर हमेशा हर पर्चे की जांच और स्वीकृति देता है।',
      },
      {
        id: 'rights',
        text: 'आप कभी भी रिसेप्शन पर अपनी सहमति वापस ले सकते हैं या अपने रिकॉर्ड की प्रति मांग सकते हैं।',
      },
    ],
    printNotice: 'डेस्क सूचना प्रिंट करें',
    footerBrand: 'क्लिनिक OS द्वारा संचालित',
    languageLabel: 'गोपनीयता सूचना की भाषा',
  },
};

export function formatClinicNameFromSlug(slug: string): string {
  const cleaned = slug
    .replace(/[-_]+/g, ' ')
    .replace(/[^a-zA-Z0-9\s]/g, '')
    .trim()
    .replace(/\s+/g, ' ');

  if (!cleaned) {
    return 'Arogya Care Clinic';
  }

  return cleaned
    .split(' ')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}
