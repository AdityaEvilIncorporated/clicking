import type { Duration, Frequency, Language, RxDraft } from '@clinic-os/schemas';

export interface PublicRxMeta {
  clinicName: string;
  expired: boolean;
  lockedUntil: string | null;
  language: Language;
}

export interface PatientRxCardData {
  id: string;
  version: number;
  approvedAt: string | null;
  language: Language;
  clinic: {
    name: string;
  };
  doctor: {
    name: string | null;
    qualifications: string[];
    registrationNumber: string | null;
    council: string | null;
  };
  patient: {
    fullName: string;
    ageYears: number | null;
    sex: string | null;
  };
  rx: RxDraft;
  pdfPath: string;
}

export type ScheduleDisplay =
  | {
      kind: 'slots';
      morning: string;
      afternoon: string;
      night: string;
    }
  | {
      kind: 'text';
      en: string;
      hi: string;
    };

const THREE_PART_RE = /^(\d+(?:\.5)?)-(\d+(?:\.5)?)-(\d+(?:\.5)?)$/;

export function parseScheduleSlots(frequency: Frequency | null): ScheduleDisplay {
  if (!frequency) {
    return { kind: 'text', en: 'As directed by doctor', hi: 'डॉक्टर के निर्देशानुसार' };
  }
  const match = THREE_PART_RE.exec(frequency);
  if (match) {
    return {
      kind: 'slots',
      morning: match[1] ?? '0',
      afternoon: match[2] ?? '0',
      night: match[3] ?? '0',
    };
  }
  switch (frequency) {
    case 'OD':
      return { kind: 'slots', morning: '1', afternoon: '0', night: '0' };
    case 'BD':
      return { kind: 'slots', morning: '1', afternoon: '0', night: '1' };
    case 'TDS':
      return { kind: 'slots', morning: '1', afternoon: '1', night: '1' };
    case 'HS':
      return { kind: 'slots', morning: '0', afternoon: '0', night: '1' };
    case 'QID':
      return { kind: 'text', en: '4 times a day (1-1-1-1)', hi: 'दिन में 4 बार (1-1-1-1)' };
    case 'SOS':
      return { kind: 'text', en: 'Only when needed (SOS)', hi: 'केवल ज़रूरत पड़ने पर' };
    case 'STAT':
      return { kind: 'text', en: 'Single dose immediately', hi: 'तुरंत एक खुराक लें' };
    case 'Q4H':
      return { kind: 'text', en: 'Every 4 hours', hi: 'हर 4 घंटे में लें' };
    case 'Q6H':
      return { kind: 'text', en: 'Every 6 hours', hi: 'हर 6 घंटे में लें' };
    case 'Q8H':
      return { kind: 'text', en: 'Every 8 hours', hi: 'हर 8 घंटे में लें' };
    case 'Q12H':
      return { kind: 'text', en: 'Every 12 hours', hi: 'हर 12 घंटे में लें' };
    case 'ALT_DAY':
      return { kind: 'text', en: 'Every alternate day', hi: 'एक दिन छोड़कर लें' };
    case 'WEEKLY':
      return { kind: 'text', en: 'Once every week', hi: 'सप्ताह में एक बार लें' };
    case 'MONTHLY':
      return { kind: 'text', en: 'Once every month', hi: 'महीने में एक बार लें' };
    default:
      return { kind: 'text', en: frequency, hi: frequency };
  }
}

const INSTRUCTION_HI_MAP: [RegExp, string][] = [
  [/^after\s+(food|meals?)$/i, 'खाना खाने के बाद लें'],
  [/^before\s+(food|meals?)$/i, 'खाना खाने से पहले लें'],
  [/^with\s+(food|meals?)$/i, 'खाने के साथ लें'],
  [/^empty\s+stomach$/i, 'खाली पेट लें'],
  [/^at\s+bedtime$/i, 'रात को सोते समय लें'],
  [/^with\s+warm\s+water$/i, 'गुनगुने पानी के साथ लें'],
  [/^with\s+milk$/i, 'दूध के साथ लें'],
];

export function formatMealAndDuration(
  instructions: string | null,
  duration: Duration | null,
  language: Language,
): string {
  const parts: string[] = [];

  if (instructions && instructions.trim()) {
    const trimmed = instructions.trim();
    if (language === 'hi') {
      let mapped: string | null = null;
      for (const [re, hi] of INSTRUCTION_HI_MAP) {
        if (re.test(trimmed)) {
          mapped = hi;
          break;
        }
      }
      parts.push(mapped ?? trimmed);
    } else {
      const lower = trimmed.toLowerCase();
      parts.push(lower.startsWith('take ') ? trimmed : `Take ${lower}`);
    }
  }

  if (duration) {
    if (duration === 'CONTINUE') {
      parts.push(language === 'hi' ? 'अगली जांच तक जारी रखें' : 'Continue until review');
    } else if (language === 'hi') {
      const unitHi =
        duration.unit === 'days' ? 'दिन' : duration.unit === 'weeks' ? 'सप्ताह' : 'महीने';
      parts.push(`${duration.value} ${unitHi} तक`);
    } else {
      const singular =
        duration.unit === 'days' ? 'day' : duration.unit === 'weeks' ? 'week' : 'month';
      const unitEn = duration.value === 1 ? singular : duration.unit;
      parts.push(`For ${duration.value} ${unitEn}`);
    }
  }

  return parts.join(' · ');
}

const MONTHS_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const MONTHS_HI = [
  'जनवरी',
  'फ़रवरी',
  'मार्च',
  'अप्रैल',
  'मई',
  'जून',
  'जुलाई',
  'अगस्त',
  'सितंबर',
  'अक्टूबर',
  'नवंबर',
  'दिसंबर',
] as const;

export function formatCardDate(iso: string | null, language: Language): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const ist = new Date(d.getTime() + 330 * 60_000);
  const month =
    language === 'hi'
      ? (MONTHS_HI[ist.getUTCMonth()] ?? 'जनवरी')
      : (MONTHS_EN[ist.getUTCMonth()] ?? 'Jan');
  return `${ist.getUTCDate()} ${month} ${ist.getUTCFullYear()}`;
}

export function formatPatientSummary(
  patient: PatientRxCardData['patient'],
  language: Language,
): string {
  const suffix: string[] = [];
  if (patient.ageYears !== null) {
    suffix.push(language === 'hi' ? `${patient.ageYears} वर्ष` : `${patient.ageYears}`);
  }
  if (patient.sex) {
    if (language === 'hi') {
      suffix.push(patient.sex === 'male' ? 'पुरुष' : patient.sex === 'female' ? 'महिला' : 'अन्य');
    } else {
      suffix.push(patient.sex === 'male' ? 'M' : patient.sex === 'female' ? 'F' : 'O');
    }
  }
  if (suffix.length === 0) return patient.fullName;
  return language === 'hi'
    ? `${patient.fullName} · ${suffix.join(' ')}`
    : `${patient.fullName} · ${suffix.join('')}`;
}

function formatIcsDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function escapeIcsText(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll(',', '\\,')
    .replaceAll(';', '\\;')
    .replace(/\r?\n/g, '\\n');
}

/**
 * Generates an RFC 5545 `.ics` calendar file for a follow-up visit.
 * ZERO PHI: includes only clinic name, doctor name, and scheduled date.
 */
export function buildFollowUpIcs(opts: {
  clinicName: string;
  doctorName?: string | null;
  afterDays: number;
  issuedAt?: string | null;
}): string {
  const base = opts.issuedAt ? new Date(opts.issuedAt) : new Date();
  const safeBase = Number.isNaN(base.getTime()) ? new Date() : base;
  const target = new Date(safeBase.getTime() + opts.afterDays * 86_400_000);
  const nextDay = new Date(target.getTime() + 86_400_000);

  const summary = `Follow-up visit — ${opts.clinicName}`;
  const description = opts.doctorName
    ? `Scheduled follow-up with ${opts.doctorName} at ${opts.clinicName}.`
    : `Scheduled follow-up visit at ${opts.clinicName}.`;

  const stamp = `${formatIcsDate(safeBase)}T000000Z`;

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Soma by AnAtom//Follow-up Reminder//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:followup-${formatIcsDate(target)}@clinicos.local`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${formatIcsDate(target)}`,
    `DTEND;VALUE=DATE:${formatIcsDate(nextDay)}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
