// Consult workspace form model (T-022): the doctor's working copy ↔ RxDraft. Pure functions, no
// network. The AI's values are only ever copied, never invented: a null stays null until the
// doctor picks a value, and approval is decided by @clinic-os/scribe's approvalBlockers.
import {
  RxDraftSchema,
  type Duration,
  type Frequency,
  type RxDraft,
  type RxDraftDrug,
} from '@clinic-os/schemas';
import { ScribeDraftSchema, type MedReview } from '@clinic-os/scribe';

export interface MedRow {
  /** Stable React key (rows can be removed and re-added). */
  key: string;
  med: RxDraftDrug;
  /** The drugs_master row the doctor (or a GREEN match) chose; null for typed rows. */
  drugId: string | null;
  /** The scribe's review of this row when it came from an AI draft. */
  review: MedReview | null;
  /** An ungrounded AI row: blocks approval until the doctor keeps or removes it. */
  unconfirmed: boolean;
}

export interface ConsultForm {
  complaints: string;
  diagnosis: string;
  certainty: 'provisional' | 'confirmed' | null;
  tests: string;
  advice: string;
  followUpDays: number | null;
  rows: MedRow[];
  /** The draft the form started from (keeps quotes, prior meds and audio quality). */
  base: RxDraft | null;
}

let seq = 0;
export const rowKey = (): string => `row-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export function emptyForm(): ConsultForm {
  return {
    complaints: '',
    diagnosis: '',
    certainty: null,
    tests: '',
    advice: '',
    followUpDays: null,
    rows: [],
    base: null,
  };
}

export const EMPTY_RX: RxDraft = {
  chief_complaints: [],
  diagnosis: [],
  investigations: [],
  advice: [],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: null,
  audio_quality: null,
  medications: [],
};

export function blankMed(over: Partial<RxDraftDrug> = {}): RxDraftDrug {
  return {
    brand: null,
    generic_salt: null,
    dose: null,
    frequency: null,
    duration: null,
    route: null,
    instructions: null,
    source_quote: null,
    confidence: null,
    ...over,
  };
}

/** "Fever, dry cough x 3 days" → ["Fever", "dry cough x 3 days"]. */
export function splitList(text: string): string[] {
  return text
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

export function formFromRx(
  rx: RxDraft,
  review: readonly MedReview[] | null,
  opts: { fromAi: boolean },
): ConsultForm {
  const dx = rx.diagnosis[0] ?? null;
  return {
    complaints: rx.chief_complaints.map((c) => c.text).join(', '),
    diagnosis: rx.diagnosis.map((d) => d.text).join(', '),
    certainty: dx?.certainty ?? null,
    tests: rx.investigations.map((i) => i.name).join(', '),
    advice: rx.advice.map((a) => a.text).join(', '),
    followUpDays: rx.follow_up?.after_days ?? null,
    rows: rx.medications.map((med, i) => {
      const r = review?.[i] ?? null;
      return {
        key: rowKey(),
        med,
        drugId: r?.match?.drug_id ?? null,
        review: r,
        // Without a review (an unchecked draft) every AI row needs an explicit Keep.
        unconfirmed: opts.fromAi && (r === null || r.flags.includes('UNGROUNDED')),
      };
    }),
    base: rx,
  };
}

const quoteFor = <T extends { source_quote: string | null }>(
  base: readonly T[],
  text: string,
  textOf: (t: T) => string,
): string | null =>
  base.find((b) => textOf(b).toLowerCase() === text.toLowerCase())?.source_quote ?? null;

export function rxFromForm(form: ConsultForm): RxDraft {
  const base = form.base ?? EMPTY_RX;
  const dxTexts = splitList(form.diagnosis);
  const followQuote =
    base.follow_up && base.follow_up.after_days === form.followUpDays
      ? base.follow_up.source_quote
      : null;
  return {
    chief_complaints: splitList(form.complaints).map((text) => {
      const prior = base.chief_complaints.find((c) => c.text.toLowerCase() === text.toLowerCase());
      return {
        text,
        source_quote: prior?.source_quote ?? null,
        confidence: prior?.confidence ?? null,
      };
    }),
    diagnosis: dxTexts.map((text) => ({
      text,
      certainty: form.certainty,
      source_quote: quoteFor(base.diagnosis, text, (d) => d.text),
      confidence: null,
    })),
    investigations: splitList(form.tests).map((name) => ({
      name,
      source_quote: quoteFor(base.investigations, name, (i) => i.name),
    })),
    advice: splitList(form.advice).map((text) => ({
      text,
      source_quote: quoteFor(base.advice, text, (a) => a.text),
    })),
    prior_meds_mentioned_not_prescribed: base.prior_meds_mentioned_not_prescribed,
    follow_up:
      form.followUpDays === null
        ? null
        : { after_days: form.followUpDays, condition: null, source_quote: followQuote },
    audio_quality: base.audio_quality,
    medications: form.rows.map((r) => r.med),
  };
}

/** What a capture slot hands back: a ScribeDraft (reviewed) or a bare RxDraft (unreviewed). */
export function draftFromSlot(
  payload: unknown,
): { rx: RxDraft; review: MedReview[] | null } | null {
  const scribe = ScribeDraftSchema.safeParse(payload);
  if (scribe.success) return { rx: scribe.data.rx, review: scribe.data.review };
  const rx = RxDraftSchema.safeParse(payload);
  if (rx.success) return { rx: rx.data, review: null };
  return null;
}

/** Adds AI rows to what the doctor already typed (an empty form takes the whole draft). */
export function mergeDraft(
  form: ConsultForm,
  draft: { rx: RxDraft; review: MedReview[] | null },
): ConsultForm {
  const next = formFromRx(draft.rx, draft.review, { fromAi: true });
  const isEmpty =
    form.rows.length === 0 && !form.complaints && !form.diagnosis && !form.advice && !form.tests;
  if (isEmpty) return next;
  const keep = (a: string, b: string) => (a.trim() ? a : b);
  return {
    ...form,
    complaints: keep(form.complaints, next.complaints),
    diagnosis: keep(form.diagnosis, next.diagnosis),
    certainty: form.certainty ?? next.certainty,
    tests: keep(form.tests, next.tests),
    advice: keep(form.advice, next.advice),
    followUpDays: form.followUpDays ?? next.followUpDays,
    rows: [...form.rows, ...next.rows],
    base: draft.rx,
  };
}

// ───────────── Cell options (1-click popovers) ─────────────

export const DOSE_OPTIONS = [
  '1 tablet',
  '½ tablet',
  '2 tablets',
  '1 capsule',
  '5 ml',
  '10 ml',
  '1 puff',
  '1 drop',
] as const;
export const FREQUENCY_OPTIONS: readonly { value: Frequency; label: string }[] = [
  { value: '1-0-1', label: '1-0-1' },
  { value: '1-1-1', label: '1-1-1' },
  { value: '1-0-0', label: '1-0-0' },
  { value: '0-0-1', label: '0-0-1 (Night)' },
  { value: '1-1-1-1', label: '1-1-1-1' },
  { value: 'SOS', label: 'SOS' },
  { value: 'STAT', label: 'STAT' },
  { value: 'WEEKLY', label: 'Weekly' },
];
export const TIMING_OPTIONS = [
  'After food',
  'Before food',
  'Empty stomach',
  'At bedtime',
  'With food',
] as const;
export const DAYS_OPTIONS: readonly { value: Duration; label: string }[] = [
  { value: { value: 3, unit: 'days' }, label: '3d' },
  { value: { value: 5, unit: 'days' }, label: '5d' },
  { value: { value: 7, unit: 'days' }, label: '7d' },
  { value: { value: 10, unit: 'days' }, label: '10d' },
  { value: { value: 14, unit: 'days' }, label: '14d' },
  { value: { value: 1, unit: 'months' }, label: '1 month' },
  { value: 'CONTINUE', label: 'Continue' },
];
export const FOLLOW_UP_OPTIONS = [3, 5, 7, 14, 30] as const;

const UNIT_SHORT = { days: 'd', weeks: 'w', months: 'mo' } as const;
const UNIT_LONG = { days: 'day', weeks: 'week', months: 'month' } as const;

export function durationShort(d: Duration | null): string | null {
  if (d === null) return null;
  if (d === 'CONTINUE') return 'Continue';
  return `${d.value}${UNIT_SHORT[d.unit]}`;
}

export function durationLong(d: Duration | null): string | null {
  if (d === null) return null;
  if (d === 'CONTINUE') return 'continue';
  return `${d.value} ${UNIT_LONG[d.unit]}${d.value === 1 ? '' : 's'}`;
}

/** Instruction text as the doctor sees it ("after food" → "After food"). */
export function sentenceCase(s: string | null): string | null {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}
