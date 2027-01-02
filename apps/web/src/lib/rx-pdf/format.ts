import {
  RX_REQUIRED_FOR_APPROVAL,
  type Duration,
  type Frequency,
  type Language,
  type RxDraft,
  type RxDraftDrug,
  type Sex,
  type Vitals,
} from '@clinic-os/schemas';
import { resolveStyle } from './letterhead-theme';
import type { ResolvedPdfMargins, RxPdfInput, RxPdfLetterhead } from './types';

export const MM_TO_PT = 72 / 25.4;

export const DEFAULT_LETTERHEAD: Required<RxPdfLetterhead> = {
  mode: 'blank',
  paper_size: 'A4',
  top_margin_mm: 28,
  bottom_margin_mm: 24,
  left_margin_mm: 16,
  opening_hours: '',
  style: 'classic',
  accent_color: 'navy',
  show_emblem: true,
  header_badge: '',
  doctor_credentials: '',
  email: '',
  footer_note: '',
  show_drug_count: false,
  valid_days: null,
};

/**
 * What an approved prescription leaves out, in words. Only possible where the clinic's check for a
 * missing dose is off (D-067): the paper then says so instead of showing nothing. Null = complete.
 * The Hindi words still need a Hindi speaker's check.
 */
export function formatNotWritten(
  med: Pick<RxDraftDrug, 'dose' | 'frequency' | 'duration'>,
  lang: Language,
): string | null {
  const words =
    lang === 'hi'
      ? { dose: 'खुराक', frequency: 'कितनी बार', duration: 'कितने दिन' }
      : { dose: 'dose', frequency: 'how often', duration: 'number of days' };
  const missing = RX_REQUIRED_FOR_APPROVAL.filter((field) => med[field] === null);
  if (missing.length === 0) return null;
  return `${lang === 'hi' ? 'नहीं लिखा' : 'Not written'}: ${missing.map((f) => words[f]).join(', ')}`;
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

export function computePageMarginsPt(letterhead?: Partial<RxPdfLetterhead>): ResolvedPdfMargins {
  const mode = letterhead?.mode ?? DEFAULT_LETTERHEAD.mode;
  const paperSize = letterhead?.paper_size ?? DEFAULT_LETTERHEAD.paper_size;
  const topMm = clamp(letterhead?.top_margin_mm ?? DEFAULT_LETTERHEAD.top_margin_mm, 0, 120);
  const bottomMm = clamp(
    letterhead?.bottom_margin_mm ?? DEFAULT_LETTERHEAD.bottom_margin_mm,
    0,
    100,
  );
  const leftMm = clamp(letterhead?.left_margin_mm ?? DEFAULT_LETTERHEAD.left_margin_mm, 5, 40);
  const rightMm = 14;

  // In `blank` mode, the clinic letterhead is printed at the top with a balanced 14 mm top margin.
  // In `preprinted` mode, the clinic header is omitted and exact `top_margin_mm` blank space is reserved.
  const effectiveTopMm = mode === 'preprinted' ? topMm : Math.min(topMm, 18);

  return {
    paperSize,
    mode,
    showClinicHeader: mode === 'blank',
    topMm: effectiveTopMm,
    bottomMm,
    leftMm,
    rightMm,
    paddingTopPt: Math.round(effectiveTopMm * MM_TO_PT * 100) / 100,
    paddingBottomPt: Math.round(bottomMm * MM_TO_PT * 100) / 100,
    paddingLeftPt: Math.round(leftMm * MM_TO_PT * 100) / 100,
    paddingRightPt: Math.round(rightMm * MM_TO_PT * 100) / 100,
  };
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

export function formatRxDate(iso: string | undefined, language: Language): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  // Format in IST (UTC+05:30) consistently across Node/Cloudflare Workers/browser locales.
  const ist = new Date(date.getTime() + 330 * 60_000);
  const day = ist.getUTCDate();
  const monthIdx = ist.getUTCMonth();
  const year = ist.getUTCFullYear();
  const month =
    language === 'hi' ? (MONTHS_HI[monthIdx] ?? 'जनवरी') : (MONTHS_EN[monthIdx] ?? 'Jan');
  return `${day} ${month} ${year}`;
}

export function formatPatientDemographics(
  ageYears: number | null | undefined,
  sex: Sex | null | undefined,
  language: Language,
): string {
  const parts: string[] = [];
  if (ageYears !== null && ageYears !== undefined) {
    parts.push(language === 'hi' ? `${ageYears} वर्ष` : `${ageYears}y`);
  }
  if (sex) {
    if (language === 'hi') {
      parts.push(sex === 'male' ? 'पुरुष' : sex === 'female' ? 'महिला' : 'अन्य');
    } else {
      parts.push(sex === 'male' ? 'M' : sex === 'female' ? 'F' : 'O');
    }
  }
  return parts.join(' / ');
}

const FREQUENCY_EN: Record<string, string> = {
  OD: '1-0-0 (Once daily)',
  BD: '1-0-1 (Twice daily)',
  TDS: '1-1-1 (Thrice daily)',
  QID: '1-1-1-1 (Four times daily)',
  HS: '0-0-1 (At bedtime)',
  SOS: 'As needed (SOS)',
  STAT: 'Immediately (Single dose)',
  Q4H: 'Every 4 hours',
  Q6H: 'Every 6 hours',
  Q8H: 'Every 8 hours',
  Q12H: 'Every 12 hours',
  ALT_DAY: 'Alternate days',
  WEEKLY: 'Once weekly',
  MONTHLY: 'Once monthly',
};

const FREQUENCY_HI: Record<string, string> = {
  OD: '1-0-0 (दिन में एक बार)',
  BD: '1-0-1 (सुबह और रात)',
  TDS: '1-1-1 (सुबह, दोपहर, रात)',
  QID: '1-1-1-1 (दिन में चार बार)',
  HS: '0-0-1 (रात को सोते समय)',
  SOS: 'ज़रूरत पड़ने पर',
  STAT: 'तुरंत एक खुराक',
  Q4H: 'हर 4 घंटे में',
  Q6H: 'हर 6 घंटे में',
  Q8H: 'हर 8 घंटे में',
  Q12H: 'हर 12 घंटे में',
  ALT_DAY: 'एक दिन छोड़कर',
  WEEKLY: 'सप्ताह में एक बार',
  MONTHLY: 'महीने में एक बार',
};

export function formatFrequency(frequency: Frequency | null, language: Language): string {
  if (!frequency) return language === 'hi' ? 'निर्देशानुसार' : 'As directed';
  if (language === 'hi') {
    const mapped = FREQUENCY_HI[frequency];
    if (mapped) return mapped;
    return frequency;
  }
  return FREQUENCY_EN[frequency] ?? frequency;
}

export function formatDuration(duration: Duration | null, language: Language): string {
  if (!duration) return '';
  if (duration === 'CONTINUE') {
    return language === 'hi' ? 'अगली जांच तक जारी रखें' : 'Continue until review';
  }
  const { value, unit } = duration;
  if (language === 'hi') {
    const unitHi = unit === 'days' ? 'दिन' : unit === 'weeks' ? 'सप्ताह' : 'महीने';
    return `${value} ${unitHi} तक`;
  }
  const singular = unit === 'days' ? 'day' : unit === 'weeks' ? 'week' : 'month';
  return `${value} ${value === 1 ? singular : unit}`;
}

const INSTRUCTION_HI_MAP: [RegExp, string][] = [
  [/^after\s+(food|meals?)$/i, 'खाना खाने के बाद'],
  [/^before\s+(food|meals?)$/i, 'खाना खाने से पहले'],
  [/^with\s+(food|meals?)$/i, 'खाने के साथ'],
  [/^empty\s+stomach$/i, 'खाली पेट'],
  [/^at\s+bedtime$/i, 'रात को सोते समय'],
  [/^with\s+warm\s+water$/i, 'गुनगुने पानी के साथ'],
  [/^with\s+milk$/i, 'दूध के साथ'],
  [/^if\s+fever$/i, 'बुखार होने पर'],
  [/^if\s+pain$/i, 'दर्द होने पर'],
];

export function formatInstructions(instructions: string | null, language: Language): string {
  if (!instructions) return '';
  const trimmed = instructions.trim();
  if (!trimmed) return '';
  if (language === 'hi') {
    for (const [pattern, hi] of INSTRUCTION_HI_MAP) {
      if (pattern.test(trimmed)) return hi;
    }
    return trimmed;
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function formatFollowUp(followUp: RxDraft['follow_up'], language: Language): string | null {
  if (!followUp) return null;
  const parts: string[] = [];
  if (followUp.after_days !== null) {
    parts.push(
      language === 'hi'
        ? `${followUp.after_days} दिन बाद पुनः दिखाएं`
        : `Review after ${followUp.after_days} ${followUp.after_days === 1 ? 'day' : 'days'}`,
    );
  }
  if (followUp.condition) {
    parts.push(followUp.condition);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** "BP 130/85 · 100.2°F · 72 kg": only what was measured, or an empty text. */
export function formatVitals(v: Vitals | undefined, language: Language): string {
  if (!v) return '';
  const hi = language === 'hi';
  const parts: string[] = [];
  if (v.bp_systolic != null && v.bp_diastolic != null) {
    parts.push(`${hi ? 'बीपी' : 'BP'} ${v.bp_systolic}/${v.bp_diastolic}`);
  }
  if (v.temperature_f != null) parts.push(`${v.temperature_f}°F`);
  if (v.weight_kg != null) parts.push(`${v.weight_kg} ${hi ? 'किलो' : 'kg'}`);
  if (v.height_cm != null) parts.push(`${v.height_cm} ${hi ? 'सेमी' : 'cm'}`);
  if (v.pulse_bpm != null) parts.push(`${hi ? 'नाड़ी' : 'Pulse'} ${v.pulse_bpm}`);
  if (v.spo2_pct != null) parts.push(`SpO2 ${v.spo2_pct}%`);
  if (v.rbs_mg_dl != null) parts.push(`${hi ? 'शुगर' : 'Sugar'} ${v.rbs_mg_dl} mg/dL`);
  return parts.join(' · ');
}

export interface RxPdfLabels {
  patient: string;
  date: string;
  complaints: string;
  diagnosis: string;
  rxHeading: string;
  tests: string;
  advice: string;
  followUp: string;
  regNo: string;
  signature: string;
  calibrationTitle: string;
}

export function labelsForLanguage(language: Language): RxPdfLabels {
  if (language === 'hi') {
    return {
      patient: 'मरीज़',
      date: 'दिनांक',
      complaints: 'मुख्य लक्षण',
      diagnosis: 'निदान',
      rxHeading: 'दवाइयां (Rx)',
      tests: 'जांच',
      advice: 'सलाह',
      followUp: 'पुनः परामर्श',
      regNo: 'पंजीकरण क्र.',
      signature: 'चिकित्सक के हस्ताक्षर',
      calibrationTitle: 'लेटरहेड मार्जिन परीक्षण',
    };
  }
  return {
    patient: 'Patient',
    date: 'Date',
    complaints: 'Complaints',
    diagnosis: 'Diagnosis',
    rxHeading: 'Rx',
    tests: 'Investigations',
    advice: 'Advice',
    followUp: 'Follow-up',
    regNo: 'Reg. No.',
    signature: 'Doctor Signature',
    calibrationTitle: 'Letterhead Margin Calibration Test',
  };
}

/**
 * Deterministic ordered text representation of the prescription PDF (used for snapshot tests and
 * verifying strict single-language rendering + pre-printed letterhead header omission).
 */
export function extractRxPdfTextLines(input: RxPdfInput): string[] {
  const margins = computePageMarginsPt(input.letterhead);
  const labels = labelsForLanguage(input.language);
  const lh = input.letterhead;
  const styleKind = resolveStyle(lh?.style);
  const isHospital = styleKind === 'hospital';
  const showDrugCount =
    lh?.show_drug_count === true || (isHospital && lh?.show_drug_count !== false);
  const validDays = lh?.valid_days ?? null;
  const lines: string[] = [];

  if (input.calibrationTest) {
    lines.push(
      `${labels.calibrationTitle} · ${margins.paperSize} · ${margins.mode}`,
      `Top: ${margins.topMm} mm | Bottom: ${margins.bottomMm} mm | Left: ${margins.leftMm} mm`,
    );
  }

  if (margins.showClinicHeader) {
    if (isHospital && lh?.header_badge?.trim()) {
      lines.push(lh.header_badge.trim());
    }
    lines.push(input.clinic.name);
    const location = [input.clinic.address, input.clinic.city, input.clinic.state]
      .filter((v): v is string => Boolean(v && v.trim()))
      .join(', ');
    if (location) lines.push(location);
    const contactLine = [input.clinic.phone, lh?.email, lh?.opening_hours]
      .filter((v): v is string => Boolean(v && v.trim()))
      .join(' · ');
    if (contactLine) lines.push(contactLine);
    const docHeader = [
      input.doctor.name,
      input.doctor.qualifications?.length ? input.doctor.qualifications.join(', ') : null,
      input.doctor.registrationNumber ? `${labels.regNo} ${input.doctor.registrationNumber}` : null,
    ]
      .filter((v): v is string => Boolean(v))
      .join(' · ');
    if (docHeader) lines.push(docHeader);
    if (lh?.doctor_credentials?.trim()) {
      lines.push(lh.doctor_credentials.trim());
    }
  }

  const demo = formatPatientDemographics(input.patient.ageYears, input.patient.sex, input.language);
  const patientLine = demo ? `${input.patient.fullName} · ${demo}` : input.patient.fullName;
  lines.push(`${labels.patient}: ${patientLine}`);

  const dateText = formatRxDate(input.issuedAt, input.language);
  if (dateText) lines.push(`${labels.date}: ${dateText}`);

  const vitalsText = formatVitals(input.patient.vitals, input.language);
  if (vitalsText) lines.push(vitalsText);

  if (input.rx.chief_complaints.length > 0) {
    lines.push(`${labels.complaints}: ${input.rx.chief_complaints.map((c) => c.text).join(', ')}`);
  }

  if (input.rx.diagnosis.length > 0) {
    lines.push(`${labels.diagnosis}: ${input.rx.diagnosis.map((d) => d.text).join(', ')}`);
  }

  lines.push(labels.rxHeading);
  input.rx.medications.forEach((med, idx) => {
    const primary = med.brand ?? med.generic_salt ?? '';
    lines.push(`${idx + 1}. ${primary}`);
    if (med.brand && med.generic_salt) {
      lines.push(`   ${med.generic_salt}`);
    }
    const scheduleParts = [
      med.dose,
      formatFrequency(med.frequency, input.language),
      formatInstructions(med.instructions, input.language),
      formatDuration(med.duration, input.language),
      formatNotWritten(med, input.language),
    ].filter((v): v is string => Boolean(v && v.trim()));
    if (scheduleParts.length > 0) {
      lines.push(`   ${scheduleParts.join(' · ')}`);
    }
  });

  if (input.rx.investigations.length > 0) {
    lines.push(`${labels.tests}: ${input.rx.investigations.map((t) => t.name).join(', ')}`);
  }

  if (input.rx.advice.length > 0) {
    lines.push(`${labels.advice}: ${input.rx.advice.map((a) => a.text).join('; ')}`);
  }

  const followUpText = formatFollowUp(input.rx.follow_up, input.language);
  if (followUpText) {
    lines.push(`${labels.followUp}: ${followUpText}`);
  }

  if (showDrugCount) {
    lines.push(
      input.language === 'hi'
        ? `कुल दवाइयाँ: ${input.rx.medications.length}`
        : `No. of drugs prescribed ${input.rx.medications.length}`,
    );
  }
  if (validDays) {
    lines.push(
      input.language === 'hi'
        ? `(यह पर्चा ${validDays} दिनों के लिए मान्य है)`
        : `(Prescription valid for ${validDays} days)`,
    );
  }

  lines.push(input.doctor.name);
  if (input.doctor.registrationNumber) {
    lines.push(`${labels.regNo} ${input.doctor.registrationNumber}`);
  }
  if (margins.showClinicHeader) {
    const location = [input.clinic.address, input.clinic.city, input.clinic.state]
      .filter((v): v is string => Boolean(v && v.trim()))
      .join(', ');
    const footerLine = lh?.footer_note?.trim() || (isHospital ? location : '') || null;
    if (footerLine) lines.push(footerLine);
  }

  return lines;
}
