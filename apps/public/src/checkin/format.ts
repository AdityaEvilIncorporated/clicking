import type { Language } from '@clinic-os/schemas';

export interface CheckInClinicMeta {
  name: string;
  slug: string;
  city: string | null;
  state: string | null;
  tokenPrefix: string;
  symptomChips: string[];
}

export interface IssuedTokenResult {
  token: string;
  tokenNumber: number;
  estimatedWaitMinutes: number;
  /** First name only. */
  displayName: string;
}

export const CHECKIN_COPY = {
  en: {
    headerSuffix: 'Check-In',
    languageLabel: 'Select language',
    title: 'Quick Self Check-In',
    subtitle: 'Takes less than 20 seconds',
    mobileLabel: 'Mobile Number',
    mobilePlaceholder: '98201 44120',
    fullNameLabel: 'Full Name',
    fullNamePlaceholder: 'e.g. Sunita Verma',
    ageLabel: 'Age',
    sexLabel: 'Sex',
    sexOptions: {
      male: 'Male',
      female: 'Female',
      other: 'Other',
    },
    sexUnset: 'Select',
    symptomLabel: 'Main Symptom (Optional)',
    symptomLabels: {
      Fever: 'Fever',
      'Cough / Cold': 'Cough / Cold',
      'Follow-up': 'Follow-up',
    } as Record<string, string>,
    // The notice itself comes from CONSENT_NOTICES, the same words as at the front desk.
    agreeWhatsapp: 'I agree to WhatsApp messages.',
    agreeRecording: 'I agree to the recording.',
    submitButton: 'Get Token',
    submitting: 'Issuing Token…',
    checkedInBadge: 'Checked In',
    tokenHeading: 'Your check-in number',
    confirmAtDesk:
      'Show this number at the reception desk. They will confirm your details and give you a new number for the queue.',
    waitForNewNumber: 'Wait for the new number to be called, not this one.',
    backToNumber: 'Back to my number',
    waitPrefix: 'Est. wait',
    waitUnit: 'mins',
    anotherButton: 'Check in another family member',
    unavailableTitle: 'QR Check-In Unavailable',
    unavailableBody: 'Please check in at the clinic reception desk.',
    invalidPhoneError: 'Enter a valid 10-digit mobile number.',
    missingNameError: 'Enter your full name.',
  },
  hi: {
    headerSuffix: 'चेक-इन',
    languageLabel: 'भाषा चुनें',
    title: 'त्वरित सेल्फ चेक-इन',
    subtitle: '20 सेकंड से कम समय लगता है',
    mobileLabel: 'मोबाइल नंबर',
    mobilePlaceholder: '98201 44120',
    fullNameLabel: 'पूरा नाम',
    fullNamePlaceholder: 'जैसे सुनीता वर्मा',
    ageLabel: 'उम्र',
    sexLabel: 'लिंग',
    sexOptions: {
      male: 'पुरुष',
      female: 'महिला',
      other: 'अन्य',
    },
    sexUnset: 'चुनें',
    symptomLabel: 'मुख्य लक्षण (वैकल्पिक)',
    symptomLabels: {
      Fever: 'बुखार',
      'Cough / Cold': 'खांसी / जुकाम',
      'Follow-up': 'फॉलो-अप',
    } as Record<string, string>,
    agreeWhatsapp: 'मैं WhatsApp संदेशों के लिए सहमत हूँ।',
    agreeRecording: 'मैं रिकॉर्डिंग के लिए सहमत हूँ।',
    submitButton: 'टोकन प्राप्त करें',
    submitting: 'टोकन बन रहा है…',
    checkedInBadge: 'चेक-इन हो गया',
    tokenHeading: 'आपका चेक-इन नंबर',
    confirmAtDesk:
      'यह नंबर रिसेप्शन डेस्क पर दिखाएँ। वे आपकी जानकारी की पुष्टि करके आपको कतार का नया नंबर देंगे।',
    waitForNewNumber: 'नए नंबर के बुलाए जाने का इंतज़ार करें, इस नंबर का नहीं।',
    backToNumber: 'मेरे नंबर पर वापस जाएँ',
    waitPrefix: 'अनुमानित प्रतीक्षा',
    waitUnit: 'मिनट',
    anotherButton: 'परिवार के किसी अन्य सदस्य का चेक-इन करें',
    unavailableTitle: 'क्यूआर चेक-इन उपलब्ध नहीं है',
    unavailableBody: 'कृपया क्लिनिक रिसेप्शन डेस्क पर चेक-इन करें।',
    invalidPhoneError: 'सही 10 अंकों का मोबाइल नंबर दर्ज करें।',
    missingNameError: 'अपना पूरा नाम दर्ज करें।',
  },
} as const;

export function formatClinicNameFromCheckinSlug(slug: string): string {
  const words = slug
    .trim()
    .split('-')
    .filter((w) => w.length > 0)
    .map((w) => w[0]?.toUpperCase() + w.slice(1));
  return words.length > 0 ? words.join(' ') : 'Clinic';
}

export function isValidMobileInput(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) return true;
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]\d{9}$/.test(digits.slice(2))) {
    return true;
  }
  return /^\+[1-9][0-9]{7,14}$/.test(raw.trim());
}

export function translateSymptomChip(chip: string, language: Language): string {
  if (language === 'en') return chip;
  return CHECKIN_COPY.hi.symptomLabels[chip] ?? chip;
}
