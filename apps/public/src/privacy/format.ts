import { CONSENT_NOTICES, type Language } from '@clinic-os/schemas';

export interface PrivacyPoint {
  id: 'audio' | 'whatsapp' | 'residency' | 'doctor' | 'rights';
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
 * The recording and WhatsApp words are the consent notice itself, so this page can't say less (T-138).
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
        text: `${CONSENT_NOTICES.en.ambient_recording} ${CONSENT_NOTICES.en.without_recording}`,
      },
      {
        id: 'whatsapp',
        text: CONSENT_NOTICES.en.whatsapp_rx,
      },
      {
        id: 'residency',
        text: 'Your health records are stored encrypted in Mumbai, India.',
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
    footerBrand: 'Soma by AnAtom',
    languageLabel: 'Privacy notice language',
  },
  hi: {
    title: 'रोगी गोपनीयता आश्वासन',
    subtitle: 'भारत के DPDP अधिनियम के तहत आपके स्वास्थ्य डेटा अधिकार।',
    points: [
      {
        id: 'audio',
        text: `${CONSENT_NOTICES.hi.ambient_recording} ${CONSENT_NOTICES.hi.without_recording}`,
      },
      {
        id: 'whatsapp',
        text: CONSENT_NOTICES.hi.whatsapp_rx,
      },
      {
        id: 'residency',
        text: 'आपके स्वास्थ्य रिकॉर्ड मुंबई, भारत में एन्क्रिप्ट करके रखे जाते हैं।',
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
    footerBrand: 'Soma by AnAtom',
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
