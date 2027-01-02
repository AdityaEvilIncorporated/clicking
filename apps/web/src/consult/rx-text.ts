import type {
  Duration,
  Frequency,
  RxDraft,
  RxDraftDrug,
  RxSafetyOverride,
} from '@clinic-os/schemas';
import { formatDurationLong } from '../lib/consult-api';
import { formatNotWritten } from '../lib/rx-pdf/format';

/** The words of the prescription paper, in one language at a time. */
export type PreviewLanguage = 'en' | 'hi';

export const RX_LABELS = {
  en: {
    regPrefix: 'Reg:',
    complaintsPrefix: 'C/o:',
    diagnosisPrefix: 'Dx:',
    rxHeading: 'Rx',
    testsLabel: 'Tests:',
    adviceLabel: 'Advice:',
    followUpLabel: 'Follow-Up:',
    signatureLabel: 'Signature',
    dosePending: 'Dose pending',
    emptyRx: 'Medicines you add appear here.',
  },
  hi: {
    regPrefix: 'पंजीकरण:',
    complaintsPrefix: 'लक्षण:',
    diagnosisPrefix: 'निदान:',
    rxHeading: 'दवाइयाँ',
    testsLabel: 'जाँच:',
    adviceLabel: 'सलाह:',
    followUpLabel: 'पुनः परामर्श:',
    signatureLabel: 'हस्ताक्षर',
    dosePending: 'खुराक बाकी',
    emptyRx: 'जोड़ी गई दवाइयाँ यहाँ दिखाई देंगी।',
  },
} as const;

const HINDI_FREQ_MAP: Readonly<Record<string, string>> = {
  '1-1-1': 'सुबह-दोपहर-रात',
  '1-0-1': 'सुबह-रात',
  '1-0-0': 'सुबह',
  '0-1-0': 'दोपहर',
  '0-0-1': 'रात को',
  '1-1-1-1': 'दिन में 4 बार',
  OD: 'दिन में 1 बार',
  BD: 'दिन में 2 बार',
  TDS: 'दिन में 3 बार',
  QID: 'दिन में 4 बार',
  HS: 'रात को सोते समय',
  SOS: 'जरूरत पड़ने पर',
  STAT: 'तुरंत एक बार',
  Q4H: 'हर 4 घंटे',
  Q6H: 'हर 6 घंटे',
  Q8H: 'हर 8 घंटे',
  Q12H: 'हर 12 घंटे',
  ALT_DAY: 'एक दिन छोड़कर',
  WEEKLY: 'सप्ताह में एक बार',
  MONTHLY: 'महीने में एक बार',
};

const HINDI_TIMING_MAP: Readonly<Record<string, string>> = {
  'after food': 'खाने के बाद',
  'before food': 'खाने से पहले',
  'at bedtime': 'सोते समय',
  'empty stomach': 'खाली पेट',
  'with water': 'पानी के साथ',
};

function formatFrequencyForLang(freq: Frequency, lang: PreviewLanguage): string {
  if (lang === 'en') return freq;
  return HINDI_FREQ_MAP[freq] ?? freq;
}

function formatTimingForLang(instructions: string | null, lang: PreviewLanguage): string | null {
  if (!instructions) return null;
  const trimmed = instructions.trim();
  if (!trimmed) return null;
  if (lang === 'en') return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return HINDI_TIMING_MAP[trimmed.toLowerCase()] ?? trimmed;
}

function formatDurationForLang(duration: Duration, lang: PreviewLanguage): string {
  if (lang === 'en') return formatDurationLong(duration);
  if (duration === 'CONTINUE') return 'लगातार जारी रखें';
  const unitHi = duration.unit === 'days' ? 'दिन' : duration.unit === 'weeks' ? 'सप्ताह' : 'महीने';
  return `${duration.value} ${unitHi}`;
}

function formatDoseForLang(dose: string, lang: PreviewLanguage): string {
  if (lang === 'en') return dose;
  return dose
    .replace(/\btablets?\b/gi, 'गोली')
    .replace(/\bcapsules?\b/gi, 'कैप्सूल')
    .replace(/\bpuffs?\b/gi, 'पफ')
    .replace(/\bml\b/gi, 'मि.ली.');
}

export function formatFollowUpForLang(rx: RxDraft, lang: PreviewLanguage): string | null {
  if (!rx.follow_up) return null;
  const { after_days, condition } = rx.follow_up;
  if (lang === 'hi') {
    if (after_days !== null && condition) return `${after_days} दिन बाद (${condition})`;
    if (after_days !== null) return `${after_days} दिन बाद`;
    return condition;
  }
  if (after_days !== null && condition) return `After ${after_days} days (${condition})`;
  if (after_days !== null) return `After ${after_days} ${after_days === 1 ? 'day' : 'days'}`;
  return condition;
}

export function renderMedLine(
  med: RxDraftDrug,
  lang: PreviewLanguage,
  approved = false,
): { text: string; isPending: boolean } {
  const t = RX_LABELS[lang];
  const isPending = med.dose === null || med.frequency === null || med.duration === null;
  const parts: string[] = [];

  if (isPending && approved) {
    // Final, so nothing is pending: the same words as the PDF.
    if (med.frequency !== null) parts.push(formatFrequencyForLang(med.frequency, lang));
    if (med.dose !== null) parts.push(formatDoseForLang(med.dose, lang));
    const when = formatTimingForLang(med.instructions, lang);
    if (when) parts.push(when);
    if (med.duration !== null) parts.push(formatDurationForLang(med.duration, lang));
    parts.push(formatNotWritten(med, lang) ?? '');
    return { text: parts.join(' · '), isPending };
  }

  if (med.dose === null || med.frequency === null) {
    parts.push(t.dosePending);
  } else {
    parts.push(formatFrequencyForLang(med.frequency, lang));
    parts.push(formatDoseForLang(med.dose, lang));
  }

  const timing = formatTimingForLang(med.instructions, lang);
  if (timing) parts.push(timing);

  if (med.duration === null) {
    if (parts[0] !== t.dosePending) parts.push(t.dosePending);
  } else {
    parts.push(formatDurationForLang(med.duration, lang));
  }

  return { text: parts.join(' · '), isPending };
}

const OVERRIDE_LABELS: Readonly<Record<string, string>> = {
  ALLERGY: 'Allergy',
  MAX_DAILY_DOSE: 'Max daily dose',
  DUPLICATE_SALT: 'Duplicate salt',
};

/** e.g. "Allergy warning (penicillin) overridden for Augmentin 625: tolerated before". */
export function describeOverride(o: RxSafetyOverride, rx: RxDraft): string {
  const label = OVERRIDE_LABELS[o.code] ?? 'Safety';
  const meds = o.indexes
    .map((i) => rx.medications[i]?.brand ?? rx.medications[i]?.generic_salt)
    .filter(Boolean)
    .join(', ');
  return `${label} warning${o.subject ? ` (${o.subject})` : ''} overridden${
    meds ? ` for ${meds}` : ''
  }: ${o.reason}`;
}
