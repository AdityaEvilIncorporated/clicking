import type { Delivery } from '@clinic-os/station/messaging/delivery';
import { z } from 'zod';

export const IdParamSchema = z.uuid();

function isValidIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parts = value.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

export const DateStringSchema = z
  .string()
  .trim()
  .refine(isValidIsoCalendarDate, 'expected a valid YYYY-MM-DD date');

export const ReminderLanguageSchema = z.enum(['en', 'hi']);
export type ReminderLanguage = z.infer<typeof ReminderLanguageSchema>;

export const ReminderStatusSchema = z.enum(['pending', 'sent', 'dismissed', 'completed']);
export type ReminderStatus = z.infer<typeof ReminderStatusSchema>;

export const ReminderChannelSchema = z.enum(['wa_me', 'meta_cloud']);
export type ReminderChannel = z.infer<typeof ReminderChannelSchema>;

export const FollowupOutcomeSchema = z.enum([
  'no_answer',
  'will_visit',
  'rescheduled',
  'visited_elsewhere',
  'declined',
]);
export type FollowupOutcome = z.infer<typeof FollowupOutcomeSchema>;

export const QueueFilterSchema = z.enum(['due', 'overdue', 'upcoming', 'sent', 'skipped', 'all']);
export type QueueFilter = z.infer<typeof QueueFilterSchema>;

export const DispatchModeSchema = z.enum(['auto', 'wa_me', 'meta_cloud']);
export type DispatchMode = z.infer<typeof DispatchModeSchema>;

export const SearchQueueInputSchema = z.strictObject({ q: z.string().trim().min(1).max(120) });

export const CreateReminderInputSchema = z.strictObject({
  patient_id: z.uuid(),
  encounter_id: z.uuid().nullable().optional(),
  prescription_id: z.uuid().nullable().optional(),
  due_date: DateStringSchema,
  language: ReminderLanguageSchema.default('en'),
  channel: ReminderChannelSchema.default('wa_me'),
  reason: z.string().trim().max(160).nullable().optional(),
});
export type CreateReminderInput = z.infer<typeof CreateReminderInputSchema>;

export const DispatchReminderInputSchema = z.strictObject({
  mode: DispatchModeSchema.default('auto'),
  language: ReminderLanguageSchema.optional(),
});
export type DispatchReminderInput = z.infer<typeof DispatchReminderInputSchema>;

export const UpdateReminderInputSchema = z
  .strictObject({
    status: ReminderStatusSchema.optional(),
    due_date: DateStringSchema.optional(),
    language: ReminderLanguageSchema.optional(),
    reason: z.string().trim().max(160).nullable().optional(),
    outcome: FollowupOutcomeSchema.nullable().optional(),
  })
  .refine(
    (v) =>
      v.status !== undefined ||
      v.due_date !== undefined ||
      v.language !== undefined ||
      v.reason !== undefined ||
      v.outcome !== undefined,
    {
      message: 'at least one field must be provided',
    },
  );
export type UpdateReminderInput = z.infer<typeof UpdateReminderInputSchema>;

export interface ReminderQueueItem {
  id: string;
  clinic_id: string;
  patient_id: string;
  patient_name: string;
  patient_phone_masked: string;
  encounter_id: string | null;
  prescription_id: string | null;
  due_date: string;
  language: ReminderLanguage;
  status: ReminderStatus;
  channel: ReminderChannel;
  consent_granted: boolean;
  is_overdue: boolean;
  days_overdue?: number;
  reason?: string | null;
  returned_encounter_id?: string | null;
  returned_at?: string | null;
  contact_attempts?: number;
  last_contacted_at?: string | null;
  last_outcome?: FollowupOutcome | null;
  message_preview: string;
  /** The automatic message about this date, if there is one. */
  delivery?: Delivery | null;
  sent_at: string | null;
  sent_by: string | null;
  created_at: string;
}

export interface QueueCounts {
  due: number;
  overdue?: number;
  upcoming: number;
  sent: number;
  skipped: number;
  all: number;
}

export interface FollowupTrackingSummary {
  due_today: number;
  overdue: number;
  awaiting_return: number;
  returned_30d: number;
  total_due_30d: number;
  return_rate_pct: number | null;
}

export interface QueueResponse {
  ok: true;
  today: string;
  filter: QueueFilter;
  counts: QueueCounts;
  tracking?: FollowupTrackingSummary;
  /** The name the clinic's messages carry. The preview on screen must show the same. */
  clinic_name?: string;
  /** Today plus the clinic's own number of days. The form for a new reminder starts with it. */
  default_due_date?: string;
  items: ReminderQueueItem[];
}

export interface DispatchResponse {
  ok: true;
  item: ReminderQueueItem;
  channel: ReminderChannel;
  language: ReminderLanguage;
  message_preview: string;
  wa_me_url?: string;
}

/** Returns today's calendar date in Asia/Kolkata (IST) as `YYYY-MM-DD`. */
export function todayIstDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/** Adds whole days to a `YYYY-MM-DD` date string using UTC calendar math (no DST drift). */
export function addDaysToIsoDate(isoDate: string, days: number): string {
  const parts = isoDate.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  const dt = new Date(Date.UTC(year, month - 1, day + days));
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Whole calendar days a follow-up is overdue relative to `today` (0 when due today or later). */
export function daysOverdue(dueDate: string, today: string): number {
  if (!isValidIsoCalendarDate(dueDate) || !isValidIsoCalendarDate(today)) return 0;
  const due = dueDate.split('-');
  const now = today.split('-');
  const dueMs = Date.UTC(Number(due[0]), Number(due[1]) - 1, Number(due[2]));
  const nowMs = Date.UTC(Number(now[0]), Number(now[1]) - 1, Number(now[2]));
  return Math.max(0, Math.round((nowMs - dueMs) / 86_400_000));
}

/** Extracts an optional trimmed follow-up reason (`condition`) from `structured_rx.follow_up`. */
export function extractFollowUpReason(structuredRx: unknown): string | null {
  if (!structuredRx || typeof structuredRx !== 'object') return null;
  const followUp = (structuredRx as { follow_up?: unknown }).follow_up;
  if (!followUp || typeof followUp !== 'object') return null;
  const condition = (followUp as { condition?: unknown }).condition;
  if (typeof condition !== 'string') return null;
  const cleaned = condition.trim().slice(0, 160);
  return cleaned || null;
}

/** Formats `YYYY-MM-DD` as `DD-MM-YYYY` for patient-facing reminder messages. */
export function formatDateDmy(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}-${parts[1]}-${parts[0]}`;
}

/** Formats `YYYY-MM-DD` for compact display (`21 Dec`) without timezone shifting. */
export function formatShortDueDate(isoDate: string, language: ReminderLanguage = 'en'): string {
  if (!isValidIsoCalendarDate(isoDate)) return isoDate;
  const parts = isoDate.split('-');
  const dt = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
  return new Intl.DateTimeFormat(language === 'hi' ? 'hi-IN' : 'en-IN', {
    day: '2-digit',
    month: 'short',
    timeZone: 'UTC',
  }).format(dt);
}

/** Masks a patient phone number for queue display (never exposes full phone in queue payloads). */
export function maskPhoneNumber(phone: string | null | undefined): string {
  if (!phone) return '—';
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '••••';
  return `•••• ${digits.slice(-4)}`;
}

/**
 * Extracts a scheduled follow-up due date from `prescriptions.structured_rx.follow_up`.
 * Returns `null` when no explicit date or positive `after_days` offset is present (never invents dates).
 */
export function resolveFollowUpDueDate(
  structuredRx: unknown,
  referenceTimestamp: Date | string,
): string | null {
  if (!structuredRx || typeof structuredRx !== 'object') return null;
  const followUp = (structuredRx as { follow_up?: unknown }).follow_up;
  if (!followUp || typeof followUp !== 'object') return null;

  const fu = followUp as {
    due_date?: unknown;
    date?: unknown;
    after_days?: unknown;
  };

  const explicit =
    typeof fu.due_date === 'string'
      ? fu.due_date.trim()
      : typeof fu.date === 'string'
        ? fu.date.trim()
        : '';
  if (explicit && isValidIsoCalendarDate(explicit)) {
    return explicit;
  }

  if (
    typeof fu.after_days === 'number' &&
    Number.isInteger(fu.after_days) &&
    fu.after_days >= 1 &&
    fu.after_days <= 365
  ) {
    const parsedRef =
      referenceTimestamp instanceof Date ? referenceTimestamp : new Date(referenceTimestamp);
    const baseDate = Number.isNaN(parsedRef.getTime()) ? todayIstDate() : todayIstDate(parsedRef);
    return addDaysToIsoDate(baseDate, fu.after_days);
  }

  return null;
}

const DEVANAGARI_RE = /[\u0900-\u097F]/;
const LATIN_RE = /[A-Za-z]/;

export function sanitizeClinicDisplayName(raw?: string | null): string {
  if (!raw) return 'Clinic';
  const cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || 'Clinic';
}

/**
 * Builds a strictly single-language, non-clinical follow-up reminder message (AGENTS A2 & A1.3).
 * - Never includes patient name, phone, diagnosis, medicines, or clinical condition text.
 * - English messages contain zero Devanagari characters.
 * - Hindi messages contain zero Latin letters (uses Devanagari clinic name only if purely Devanagari).
 */
export function buildReminderMessage(params: {
  language: ReminderLanguage;
  dueDate: string;
  clinicName?: string | null;
}): string {
  const dateLabel = formatDateDmy(params.dueDate);
  const clinic = sanitizeClinicDisplayName(params.clinicName);

  if (params.language === 'hi') {
    const hiClinic = DEVANAGARI_RE.test(clinic) && !LATIN_RE.test(clinic) ? clinic : 'आपके क्लिनिक';
    return `${hiClinic} की ओर से सूचना: आपकी अगली जाँच की तिथि ${dateLabel} है। समय बदलने के लिए कृपया रिसेप्शन से संपर्क करें।`;
  }

  const enClinic = !DEVANAGARI_RE.test(clinic) ? clinic : 'Your clinic';
  return `Reminder from ${enClinic}: Your follow-up visit is scheduled for ${dateLabel}. Please contact reception if you need to reschedule.`;
}

/** Single-language UI string dictionary so reminder screens never mix EN and HI on the same view. */
export function getReminderCopy(language: ReminderLanguage) {
  if (language === 'hi') {
    return {
      heading: 'फ़ॉलो-अप रिमाइंडर',
      subtitle: 'स्वीकृत पर्चों से बने आगामी विज़िट रिमाइंडर और रोगी वापसी ट्रैकिंग।',
      tabs: {
        due: 'आज देय',
        overdue: 'छूटे / विलंबित',
        upcoming: 'आगामी',
        sent: 'भेजे गए',
        skipped: 'पूर्ण / रद्द',
      },
      summary: {
        overdue: 'छूटे / विलंबित',
        dueToday: 'आज देय',
        awaitingReturn: 'वापसी प्रतीक्षित',
        returnRate: '30 दिन वापसी दर',
      },
      outcomes: {
        no_answer: 'जवाब नहीं',
        will_visit: 'आएँगे',
        rescheduled: 'तिथि बदली',
        visited_elsewhere: 'कहीं और दिखाया',
        declined: 'मना किया',
      } satisfies Record<FollowupOutcome, string>,
      newButton: 'रिमाइंडर जोड़ें',
      searchPlaceholder: 'नाम या अंतिम 4 अंक खोजें',
      searchLabel: 'खोजें',
      patientSearchLabel: 'रोगी खोजें (नाम या फ़ोन)',
      reasonLabel: 'आंतरिक कारण / नोट',
      reasonPlaceholder: 'संदेश में नहीं जाता (जैसे बुख़ार समीक्षा)',
      consentGranted: 'सहमति प्राप्त',
      consentMissing: 'सहमति नहीं',
      sendWhatsApp: 'व्हाट्सऐप भेजें',
      sendAgain: 'फिर से भेजें',
      generateWaMe: 'लिंक बनाएँ',
      sendByHand: 'खुद भेजें',
      queued: 'रिमाइंडर कुछ मिनट में भेजा जाएगा।',
      optedOut: 'रोगी ने संदेश बंद करने को कहा है।',
      mayHaveArrived: 'यह संदेश शायद पहुँच चुका है। ज़रूरत हो तो खुद भेजें।',
      markDone: 'पूर्ण करें',
      dismiss: 'छोड़ें',
      reschedule: 'तिथि बदलें',
      saveDate: 'सहेजें',
      overdue: 'विलंबित',
      daysLate: (days: number) => `${days} दिन विलंबित`,
      attempts: (n: number) => `${n} प्रयास`,
      returnedOn: (date: string) => `वापसी: ${date}`,
      previewLabel: 'संदेश पूर्वावलोकन',
      empty: 'इस सूची में कोई रिमाइंडर नहीं है।',
      loading: 'लोड हो रहा है…',
      noConsentNote: 'व्हाट्सऐप सहमति न होने पर केवल मैन्युअल लिंक उपलब्ध है।',
      outcomeSaved: 'संपर्क परिणाम सहेजा गया।',
    };
  }
  return {
    heading: 'Follow-up Reminders',
    subtitle: 'Scheduled post-visit reminders and patient return tracking.',
    tabs: {
      due: 'Due Today',
      overdue: 'Overdue',
      upcoming: 'Upcoming',
      sent: 'Sent',
      skipped: 'Done / Skipped',
    },
    summary: {
      overdue: 'Overdue / Missed',
      dueToday: 'Due Today',
      awaitingReturn: 'Awaiting Return',
      returnRate: '30d Return Rate',
    },
    outcomes: {
      no_answer: 'No answer',
      will_visit: 'Will visit',
      rescheduled: 'Rescheduled',
      visited_elsewhere: 'Visited elsewhere',
      declined: 'Declined',
    } satisfies Record<FollowupOutcome, string>,
    newButton: 'Schedule Follow-up',
    searchPlaceholder: 'Search name or last 4 digits',
    searchLabel: 'Search',
    patientSearchLabel: 'Search patient (name or phone)',
    reasonLabel: 'Internal reason / note',
    reasonPlaceholder: 'Staff only, never sent (e.g. fever review)',
    consentGranted: 'WhatsApp Consent',
    consentMissing: 'No Consent',
    sendWhatsApp: 'Send WhatsApp',
    sendAgain: 'Send again',
    generateWaMe: 'Open wa.me',
    sendByHand: 'Send by hand',
    queued: 'The reminder goes out in a few minutes.',
    optedOut: 'The patient asked for no more messages.',
    mayHaveArrived: 'This message may already have arrived. Send it by hand if needed.',
    markDone: 'Mark Done',
    dismiss: 'Skip',
    reschedule: 'Reschedule',
    saveDate: 'Save',
    overdue: 'Overdue',
    daysLate: (days: number) => `${days} ${days === 1 ? 'day' : 'days'} late`,
    attempts: (n: number) => `${n} ${n === 1 ? 'attempt' : 'attempts'}`,
    returnedOn: (date: string) => `Returned on ${date}`,
    previewLabel: 'Message preview',
    empty: 'No follow-up reminders in this queue.',
    loading: 'Loading…',
    noConsentNote: 'Manual wa.me link only until WhatsApp consent is recorded.',
    outcomeSaved: 'Call outcome saved.',
  };
}
