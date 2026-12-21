import type { Language } from '@clinic-os/schemas';

export interface CheckInClinicMeta {
  name: string;
  slug: string;
  city: string | null;
  state: string | null;
  tokenPrefix: string;
  symptomChips: string[];
}

export interface FamilyMemberChip {
  id: string;
  displayName: string;
  ageYears: number | null;
  sex: 'male' | 'female' | 'other' | null;
}

export interface IssuedTokenResult {
  token: string;
  tokenNumber: number;
  estimatedWaitMinutes: number;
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
    lookupButton: 'Find',
    lookingUp: 'Finding…',
    familyLabel: 'Select Family Member',
    newMember: '+ New',
    fullNameLabel: 'Full Name',
    fullNamePlaceholder: 'e.g. Sunita Verma',
    ageLabel: 'Age',
    sexLabel: 'Sex',
    sexOptions: {
      male: 'Male',
      female: 'Female',
      other: 'Other',
    },
    symptomLabel: 'Main Symptom (Optional)',
    symptomLabels: {
      Fever: 'Fever',
      'Cough / Cold': 'Cough / Cold',
      'Follow-up': 'Follow-up',
    } as Record<string, string>,
    consentWhatsapp: 'I consent to digital prescription & WhatsApp delivery.',
    consentAmbient: 'Allow voice-assisted notes (audio auto-deleted in 5 mins).',
    submitButton: 'Get Token',
    submitting: 'Issuing Token…',
    checkedInBadge: 'Checked In',
    tokenHeading: 'Your Token Number',
    waitPrefix: 'Est. wait',
    waitUnit: 'mins',
    anotherButton: 'Check in another family member',
    unavailableTitle: 'QR Check-In Unavailable',
    unavailableBody: 'Please check in at the clinic reception desk.',
    invalidPhoneError: 'Enter a valid 10-digit mobile number.',
    missingMemberError: 'Select a family member or enter full name.',
  },
  hi: {
    headerSuffix: 'चेक-इन',
    languageLabel: 'भाषा चुनें',
    title: 'त्वरित सेल्फ चेक-इन',
    subtitle: '20 सेकंड से कम समय लगता है',
    mobileLabel: 'मोबाइल नंबर',
    mobilePlaceholder: '98201 44120',
    lookupButton: 'खोजें',
    lookingUp: 'खोज रहे हैं…',
    familyLabel: 'परिवार का सदस्य चुनें',
    newMember: '+ नया सदस्य',
    fullNameLabel: 'पूरा नाम',
    fullNamePlaceholder: 'जैसे सुनीता वर्मा',
    ageLabel: 'उम्र',
    sexLabel: 'लिंग',
    sexOptions: {
      male: 'पुरुष',
      female: 'महिला',
      other: 'अन्य',
    },
    symptomLabel: 'मुख्य लक्षण (वैकल्पिक)',
    symptomLabels: {
      Fever: 'बुखार',
      'Cough / Cold': 'खांसी / जुकाम',
      'Follow-up': 'फॉलो-अप',
    } as Record<string, string>,
    consentWhatsapp: 'मैं डिजिटल प्रिस्क्रिप्शन और व्हाट्सऐप डिलीवरी के लिए सहमति देता/देती हूँ।',
    consentAmbient: 'वॉइस-सहायता प्राप्त नोट्स की अनुमति दें (ऑडियो 5 मिनट में स्वतः हट जाता है)।',
    submitButton: 'टोकन प्राप्त करें',
    submitting: 'टोकन बन रहा है…',
    checkedInBadge: 'चेक-इन हो गया',
    tokenHeading: 'आपका टोकन नंबर',
    waitPrefix: 'अनुमानित प्रतीक्षा',
    waitUnit: 'मिनट',
    anotherButton: 'परिवार के किसी अन्य सदस्य का चेक-इन करें',
    unavailableTitle: 'क्यूआर चेक-इन उपलब्ध नहीं है',
    unavailableBody: 'कृपया क्लिनिक रिसेप्शन डेस्क पर चेक-इन करें।',
    invalidPhoneError: 'सही 10 अंकों का मोबाइल नंबर दर्ज करें।',
    missingMemberError: 'परिवार का सदस्य चुनें या पूरा नाम दर्ज करें।',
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

export function formatMemberChipLabel(member: FamilyMemberChip): string {
  const agePart = member.ageYears !== null ? String(member.ageYears) : '';
  const sexPart =
    member.sex === 'male' ? 'M' : member.sex === 'female' ? 'F' : member.sex === 'other' ? 'O' : '';
  const suffix = `${agePart}${sexPart}`;
  return suffix ? `${member.displayName} ${suffix}` : member.displayName;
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
