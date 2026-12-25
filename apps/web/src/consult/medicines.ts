import type { SafetyAlert, UncheckedFact } from '@clinic-os/safety';
import type { Duration, Route, RxDraftDrug } from '@clinic-os/schemas';
import type { MedReview, ScribeDraft } from '@clinic-os/scribe';
import { formatDurationLong, type DrugSearchMatchDto } from '../lib/consult-api';

export interface Option {
  value: string;
  label: string;
}

export const DOSE_OPTIONS: readonly Option[] = [
  '1 tablet',
  '0.5 tablet',
  '2 tablets',
  '1 capsule',
  '5 ml',
  '10 ml',
  '1 puff',
].map((d) => ({ value: d, label: d }));

export const FREQUENCY_OPTIONS: readonly Option[] = [
  { value: '0-0-1', label: '0-0-1 (night)' },
  { value: '1-0-1', label: '1-0-1' },
  { value: '1-1-1', label: '1-1-1' },
  { value: '1-0-0', label: '1-0-0 (morning)' },
  { value: 'OD', label: 'OD (1 a day)' },
  { value: 'BD', label: 'BD (2 a day)' },
  { value: 'TDS', label: 'TDS (3 a day)' },
  { value: 'SOS', label: 'SOS (if needed)' },
];

export const TIMING_OPTIONS: readonly Option[] = [
  { value: 'after food', label: 'After food' },
  { value: 'before food', label: 'Before food' },
  { value: 'at bedtime', label: 'At bedtime' },
  { value: 'empty stomach', label: 'Empty stomach' },
  { value: 'with water', label: 'With water' },
  { value: '', label: 'None' },
];

export const durationKey = (d: Duration): string =>
  d === 'CONTINUE' ? 'CONTINUE' : `${d.value} ${d.unit}`;

const DURATIONS: readonly Duration[] = [
  ...[3, 5, 7, 14, 30].map((value): Duration => ({ value, unit: 'days' })),
  'CONTINUE',
];

export const DURATION_OPTIONS: readonly Option[] = DURATIONS.map((d) => ({
  value: durationKey(d),
  label: formatDurationLong(d),
}));

export const durationFromKey = (key: string): Duration | null =>
  DURATIONS.find((d) => durationKey(d) === key) ?? null;

/** Keeps a value that is not in the list, such as one the doctor said, as its own choice. */
export function withCurrent(options: readonly Option[], current: Option | null): readonly Option[] {
  return !current || options.some((o) => o.value === current.value)
    ? options
    : [current, ...options];
}

export function medicineName(med: RxDraftDrug): string {
  return med.brand ?? med.generic_salt ?? 'Medicine';
}

/**
 * What Enter adds when the doctor chose nothing: the medicine that was named in full (GREEN, at most
 * one), or the typed words when the list has nothing like them. Null means that the doctor must
 * choose: a similar name or another strength is another medicine.
 */
export function enterPick(
  typed: string,
  matches: readonly DrugSearchMatchDto[],
): DrugSearchMatchDto | string | null {
  if (matches.length === 0) return typed;
  return matches.find((m) => m.band === 'GREEN') ?? null;
}

/** What the list knows about the medicine, and nothing else: the rest is the doctor's to choose. */
export function newMedicine(hit: DrugSearchMatchDto | string): RxDraftDrug {
  const typed = typeof hit === 'string';
  return {
    brand: typed ? hit : formatBrandWithStrength(hit.brand_name, hit.strength),
    generic_salt: typed ? null : hit.generic_salt,
    dose: null,
    frequency: null,
    duration: null,
    route: typed ? null : routeOf(hit.dosage_form),
    instructions: null,
    source_quote: null,
    confidence: null,
  };
}

function routeOf(dosageForm: string | null): Route | null {
  const f = (dosageForm ?? '').toLowerCase();
  if (/\b(tab|cap|syrup|susp|sachet|granule|lozenge|oral)/.test(f)) return 'oral';
  if (f.includes('cream') || f.includes('ointment') || f.includes('gel') || f.includes('lotion')) {
    return 'topical';
  }
  if (f.includes('inhal') || f.includes('rotacap') || f.includes('neb')) return 'inhalation';
  if (f.includes('nasal')) return 'nasal';
  if (f.includes('eye') || f.includes('ophthalm')) return 'ophthalmic';
  if (f.includes('ear') || f.includes('otic')) return 'otic';
  if (f.includes('inject') || f.includes('iv')) return 'intravenous';
  if (f.includes('im')) return 'intramuscular';
  return null;
}

export function findReviewForMed(
  aiDraft: ScribeDraft | null,
  med: RxDraftDrug,
  index: number,
): MedReview | null {
  if (!aiDraft) return null;
  const quote = (med.source_quote ?? '').trim().toLowerCase();
  if (quote) {
    const byQuote = aiDraft.rx.medications.findIndex(
      (m) => (m.source_quote ?? '').trim().toLowerCase() === quote,
    );
    if (byQuote >= 0) return aiDraft.review[byQuote] ?? null;
  }
  const brand = (med.brand ?? '').trim().toLowerCase();
  if (brand) {
    const byBrand = aiDraft.rx.medications.findIndex(
      (m) => (m.brand ?? '').trim().toLowerCase() === brand,
    );
    if (byBrand >= 0) return aiDraft.review[byBrand] ?? null;
  }
  if (index < aiDraft.review.length && aiDraft.rx.medications[index]) {
    const orig = aiDraft.rx.medications[index];
    if (
      orig &&
      (orig.brand ?? '').trim().toLowerCase() === brand &&
      (orig.generic_salt ?? '').trim().toLowerCase() ===
        (med.generic_salt ?? '').trim().toLowerCase()
    ) {
      return aiDraft.review[index] ?? null;
    }
  }
  return null;
}

const UNCHECKED_WORDS: Record<UncheckedFact, string> = {
  allergy: 'allergy group',
  dose: 'highest daily dose',
  schedule: 'legal schedule',
  same_medicine: 'the same medicine twice',
};

/** Typed without a salt and not in the list: nothing about it could be checked (D-057). */
export const contentUnknown = (alert: SafetyAlert): boolean =>
  !alert.names && alert.not_checked?.includes('same_medicine') === true;

/** The recorded allergies were not checked against this medicine: its salt or its group is unknown. */
export const allergyUnchecked = (alert: SafetyAlert): boolean =>
  !alert.names && alert.not_checked?.includes('allergy') === true;

export function describeSafetyAlert(alert: SafetyAlert): string {
  switch (alert.code) {
    case 'ALLERGY':
      return `Allergy alert: this matches the recorded ${alert.allergen ?? 'allergen'} allergy.`;
    case 'MAX_DAILY_DOSE':
      return `More than the daily maximum of ${alert.salt ?? 'salt'}${
        alert.total_mg !== undefined && alert.limit_mg !== undefined
          ? ` (${alert.total_mg} mg/day > ${alert.limit_mg} mg limit)`
          : ''
      }.`;
    case 'DUPLICATE_SALT':
      return `Duplicate medicine: ${alert.salt ?? 'the same salt'} is in more than one row.`;
    case 'PEDIATRIC_WEIGHT_MISSING':
      return 'Child: enter the weight under Vitals to check the dose limit.';
    case 'NOT_CHECKED':
      if (alert.names) {
        return `Not checked: these may be the same medicine (${alert.names.join(', ')}). Please check it yourself.`;
      }
      if (contentUnknown(alert)) {
        return 'Not checked for allergies, the highest daily dose or the same medicine twice: Soma does not know what is in it. Add the salt, or check it yourself.';
      }
      return `Not checked for ${joinWords((alert.not_checked ?? []).map((f) => UNCHECKED_WORDS[f]))}. ${
        alert.not_checked?.includes('dose')
          ? 'Soma has no confirmed details for this medicine, or could not add up its daily dose'
          : 'Soma has no confirmed details for this medicine'
      }, so please check it yourself.`;
    case 'SCHEDULE_H1':
      return 'Schedule H1 medicine: enter it in the dispensary register.';
    case 'SCHEDULE_X':
      return 'Schedule X medicine: keep a duplicate copy of the prescription.';
  }
}

export function formatBrandWithStrength(brandName: string, strength: string | null): string {
  if (!strength) return brandName;
  const normBrand = brandName.toLowerCase();
  const normStrength = strength.toLowerCase().trim();
  if (normBrand.includes(normStrength)) return brandName;
  const digitsMatch = /^\d+(?:\.\d+)?/.exec(normStrength);
  if (digitsMatch?.[0] && new RegExp(`\\b${digitsMatch[0]}\\b`).test(normBrand)) {
    return brandName;
  }
  return `${brandName} ${strength}`.trim();
}

/** "a", "a or b", "a, b or c". */
function joinWords(words: readonly string[]): string {
  return words.length < 2
    ? words.join('')
    : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`;
}
