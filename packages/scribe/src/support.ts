// Step 2 of the deterministic post-processor (docs/04 §3.2, A1.3): every number in a medicine row
// must be backed by the words the doctor actually said, or the field becomes null and the doctor
// fills it. Pure TypeScript, no LLM. When in doubt the value is removed, never kept.
import type { RxDraftDrug } from '@clinic-os/schemas';
import {
  canonicalText,
  numbersInTokens,
  numbersInValue,
  wordNumbersInValue,
  tokenize,
} from './tokens';

/** Fields the number check can clear. `strength` = the number in the brand ("Metformin 500"). */
export const CHECKED_FIELDS = [
  'strength',
  'dose',
  'frequency',
  'duration',
  'route',
  'instructions',
] as const;
export type CheckedField = (typeof CHECKED_FIELDS)[number];

export interface SupportResult {
  med: RxDraftDrug;
  /** Fields whose value was not supported and was removed (names only, never the value). */
  removed: CheckedField[];
}

/** Other Roman spellings of the times of day. A model that listens writes them as it hears them. */
const SPELLINGS: Readonly<Record<string, string>> = {
  subha: 'subah',
  subhe: 'subah',
  subeh: 'subah',
  dopeher: 'dopahar',
  dopehar: 'dopahar',
  dophar: 'dopahar',
  sham: 'shaam',
  rat: 'raat',
};

/** Evidence words with numbers as digits, padded so `\b` cues work at both ends. */
function evidenceText(evidence: readonly string[]): string {
  return ` ${canonicalText(evidence.map((t) => SPELLINGS[t] ?? t))} `;
}

const has = (text: string, cue: RegExp): boolean => cue.test(text);

/* Spoken cues for each frequency code (Hinglish + English), after numbers become digits. */
const FREQ_CUES: Readonly<Record<string, RegExp>> = {
  OD: /\b(od|once|daily|roz|rozana|roj|everyday|1 baar|1 bar|1 time|har din|subah|dopahar|shaam|raat|morning|afternoon|evening|night|nashte)\b/,
  BD: /\b(bd|bid|twice|2 baar|2 bar|2 times|subah (aur )?shaam|subah (aur )?raat|morning (and )?(evening|night)|12 ghante|12 hours?)\b/,
  TDS: /\b(tds|tid|thrice|3 baar|3 bar|3 times)\b/,
  QID: /\b(qid|4 baar|4 bar|4 times)\b/,
  HS: /\b(hs|bedtime|sone|sote)\b/,
  SOS: /\b(sos|prn|zarurat|zaroorat|jarurat|jaroorat|need|needed|agar|jab|ho tab|ho toh|ho to|tab hi)\b/,
  STAT: /\b(stat|abhi|turant|immediately|now)\b/,
  ALT_DAY: /\b(alternate|chhod|chhodkar|doosre din|dusre din|every other)\b/,
  WEEKLY: /\b(weekly|hafte|hafta|week)\b/,
  MONTHLY: /\b(monthly|mahine|mahina|month)\b/,
};
const HOURLY = /^Q(4|6|8|12)H$/;
const CONTINUE_CUE =
  /\b(continue|continued|chalu|jaari|jari|chalne|chalate|chalao|chalega|chalta|regular|wahi|same|lete raho|lete rahiye|lete rahna|band mat|band nahi)\b/;
const UNIT_CUES: Readonly<Record<'days' | 'weeks' | 'months', RegExp>> = {
  days: /\b(din|dino|dinon|day|days|roz)\b/,
  weeks: /\b(hafte|hafta|haftey|hafton|week|weeks)\b/,
  months: /\b(mahine|mahina|mahino|mahinon|month|months)\b/,
};

const TIMES_OF_DAY: readonly RegExp[] = [
  /\b(subah|morning)\b/,
  /\b(dopahar|afternoon|noon)\b/,
  /\b(shaam|evening)\b/,
  /\b(raat|night|bedtime)\b/,
];
const timesOfDay = (text: string): number => TIMES_OF_DAY.filter((t) => t.test(text)).length;

/** "3 baar", "twice": how often a day, when it was said as a number. Several different ones: null. */
function timesADay(text: string): number | null {
  const said = new Set<number>();
  for (const m of text.matchAll(/\b([1-4]) (?:baar|bar|times?)\b/g)) said.add(Number(m[1]));
  if (/\bonce\b/.test(text)) said.add(1);
  if (/\btwice\b/.test(text)) said.add(2);
  if (/\bthrice\b/.test(text)) said.add(3);
  return said.size === 1 ? ([...said][0] ?? null) : null;
}

/** "zyada se zyada 3 baar", "do ya teen baar tak", "2 se zyada mat": the most that is allowed, not how often to take it. */
const AT_MOST =
  /\b(zyada se zyada|zyaada se zyaada|jyada se jyada|maximum|max|at most|(\d+ (ya|or|to|se) )?\d+ (baar|bar|times?) tak|up to \d+ (baar|bar|times?))\b/;
/** "hafte mein ek baar" is not once a day, and "sirf ek baar" alone is one dose, not a daily one. */
const OTHER_PERIOD =
  /\b(hafte|hafta|week|mahine|mahina|month) (mein |me |main )?(sirf |bas )?1 (baar|bar|time)\b/;
const JUST_ONCE = /\b(sirf|bas|only) (1 (baar|bar|time)|once)\b/;
const EACH_DAY = /\b(roz|rozana|roj|daily|din|day)\b/;

const PER_DAY: Readonly<Record<string, number>> = { OD: 1, HS: 1, BD: 2, TDS: 3, QID: 4 };
/** "dopahar mein ya raat mein": one of the two. ("or" is how "aur", and, is often written.) */
const ONE_OF =
  /\b(subah|dopahar|shaam|raat)( (ko|mein|me|main|ke))? ya (subah|dopahar|shaam|raat)\b/;
const WHEN_NEEDED = /\b(sos|prn|zarurat|zaroorat|jarurat|jaroorat)\b/;

/** The spoken words say another number of times a day than the code does. */
function saysOtherwise(code: string, text: string): boolean {
  const perDay = PER_DAY[code];
  if (perDay === undefined) return false;
  if (WHEN_NEEDED.test(text) || AT_MOST.test(text) || OTHER_PERIOD.test(text)) return true;
  if (JUST_ONCE.test(text) && !EACH_DAY.test(text)) return true;
  const said = timesADay(text);
  if (said !== null) return said !== perDay;
  // "subah shaam" is not once a day; "subah ya raat" is a choice of one.
  return perDay < timesOfDay(text) && !ONE_OF.test(text);
}

/**
 * "1-0-1" for "1 goli subah, 1 raat ko": the zeros are never spoken, so the filled places must be
 * exactly the times of day that were said, all with the same said amount.
 */
function patternSaid(code: string, text: string, nums: ReadonlySet<number>): boolean {
  const slots = code.split('-').map(Number);
  if (slots.length !== 3) return false;
  const [morning, noon, evening, night] = TIMES_OF_DAY.map((t) => t.test(text));
  const said = [morning, noon, evening || night];
  if (evening && night) return false;
  const filled = new Set(slots.filter((n) => n > 0));
  return (
    filled.size === 1 &&
    [...filled].every((n) => nums.has(n)) &&
    slots.every((n, i) => n > 0 === said[i])
  );
}

/** Is a frequency value backed by the evidence? Patterns need every figure; codes need a cue. */
export function frequencySupported(frequency: string, evidence: readonly string[]): boolean {
  const text = evidenceText(evidence);
  const nums = numbersInTokens(evidence);
  const code = frequency.trim().toUpperCase();
  if (/^\d+(\.5)?(-\d+(\.5)?){2,3}$/.test(code)) {
    // With times of day said, the places must fit them. Else it was read out: "ek zero ek".
    if (timesOfDay(text) >= 2 && !nums.has(0)) return patternSaid(code, text, nums);
    return numbersInValue(code).every((n) => nums.has(n));
  }
  const hourly = HOURLY.exec(code);
  if (hourly) {
    const n = hourly[1] ?? '';
    return has(text, new RegExp(`\\b(q ${n} h|${n} (ghante|ghanta|hours?|hrs?))\\b`));
  }
  if (saysOtherwise(code, text)) return false;
  // "subah … raat", "morning … night": two different times of day = twice a day, and so on.
  if ((PER_DAY[code] ?? 0) >= 2 && timesOfDay(text) === PER_DAY[code]) return !ONE_OF.test(text);
  const cue = FREQ_CUES[code];
  return cue !== undefined && has(text, cue);
}

export function durationSupported(
  duration: NonNullable<RxDraftDrug['duration']>,
  evidence: readonly string[],
): boolean {
  const text = evidenceText(evidence);
  if (duration === 'CONTINUE') return has(text, CONTINUE_CUE);
  return numbersInTokens(evidence).has(duration.value) && has(text, UNIT_CUES[duration.unit]);
}

/** Numbers written in a dose. Here "do" is always two: a dose has no verb "do" (give). */
const doseNumbers = (dose: string): number[] => [
  ...numbersInValue(dose),
  ...wordNumbersInValue(dose),
  ...tokenize(dose).flatMap((t) => (t === 'do' ? [2] : [])),
];

/** Every number in the dose ("1 tablet", "half tablet", "1/2 tablet", "5 ml") must have been said. */
export function doseSupported(dose: string, evidence: readonly string[]): boolean {
  const nums = numbersInTokens(evidence);
  return doseNumbers(dose).every((n) => nums.has(n));
}

/** "roz raat ko sote waqt" is once a day, at bedtime: the more exact code of the two. */
export function exactFrequency(frequency: string, evidence: readonly string[]): string {
  const text = evidenceText(evidence);
  const bedtime = /\b(sone|sote|bedtime)\b/.test(text) && !/\b(subah|dopahar|shaam)\b/.test(text);
  return frequency.trim().toUpperCase() === 'OD' && bedtime ? 'HS' : frequency;
}

const DOSE_WORDS: Readonly<Record<string, readonly [one: string, many: string]>> = {
  goli: ['tablet', 'tablets'],
  golis: ['tablet', 'tablets'],
  goliyan: ['tablet', 'tablets'],
  goliyaan: ['tablet', 'tablets'],
  goliya: ['tablet', 'tablets'],
  boond: ['drop', 'drops'],
  boondein: ['drop', 'drops'],
  chammach: ['spoon', 'spoons'],
  chamach: ['spoon', 'spoons'],
};

/**
 * The same dose in the form the prescription and the max dose check read: "do goli" → "2 tablets",
 * "aadhi goli" → "0.5 tablet". Only words change, never the amount. A dose with no number or more
 * than one ("ek do goli") keeps its wording.
 */
export function plainDose(dose: string): string {
  const [first = '', ...rest] = dose.trim().split(/\s+/);
  const lead = doseNumbers(first);
  const others = doseNumbers(rest.join(' '));
  const amount = lead[0];
  if (amount === undefined || lead.length > 1 || others.length > 0) return dose;
  const words = rest.map((w) => DOSE_WORDS[w.toLowerCase()]?.[amount > 1 ? 1 : 0] ?? w);
  // "5ml" and "1/2" are figures already.
  return [/\d/.test(first) ? first : String(amount), ...words].join(' ');
}

/** Every number in a text field (`instructions`, `route`) must be backed by the spoken evidence. */
export function textNumbersSupported(text: string, evidence: readonly string[]): boolean {
  const nums = numbersInTokens(evidence);
  return [...numbersInValue(text), ...wordNumbersInValue(text)].every((n) => nums.has(n));
}

/** Numbers in a brand name, digits only ("Janumet 50/500" → [50, 500], "Glycomet GP2" → [2]). */
export function brandNumbers(brand: string): number[] {
  return (brand.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
}

/** Removes the given numbers from a brand name: ("Metformin 500", [500]) → "Metformin". */
export function stripBrandNumbers(brand: string, drop: readonly number[]): string {
  let out = brand;
  for (const n of drop) {
    const digits = String(n).replace('.', '\\.');
    out = out.replace(new RegExp(`(?<![\\d.])${digits}(?![\\d.])\\s*(mg|mcg|ml|gm)?`, 'gi'), ' ');
  }
  return out
    .replace(/[\s/+-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Checks one medicine row. `evidence` = the quote words really found in the transcript (empty when
 * the row is ungrounded, so every number-bearing field is removed). `singleStrength(n)` says whether
 * the drug master has exactly one strength for this brand and it is `n` ("Dolo" → Dolo 650).
 */
export function checkSupport(
  med: RxDraftDrug,
  evidence: readonly string[],
  singleStrength: (n: number) => boolean,
): SupportResult {
  const removed: CheckedField[] = [];
  const nums = numbersInTokens(evidence);
  let brand = med.brand;
  if (brand !== null) {
    const unsupported = brandNumbers(brand).filter((n) => !nums.has(n) && !singleStrength(n));
    if (unsupported.length > 0) {
      const stripped = stripBrandNumbers(brand, unsupported);
      removed.push('strength');
      // A "brand" that is only a number stays as typed (a row needs a name) but is flagged, and
      // the pipeline marks the row RED so the doctor must pick the drug.
      if (stripped !== '') brand = stripped;
    }
  }
  let { dose, frequency, duration, route, instructions } = med;
  if (dose !== null && !doseSupported(dose, evidence)) {
    dose = null;
    removed.push('dose');
  }
  if (dose !== null) dose = plainDose(dose);
  if (frequency !== null && !frequencySupported(frequency, evidence)) {
    frequency = null;
    removed.push('frequency');
  }
  if (frequency !== null) frequency = exactFrequency(frequency, evidence);
  if (duration !== null && !durationSupported(duration, evidence)) {
    duration = null;
    removed.push('duration');
  }
  if (route !== null && !textNumbersSupported(route, evidence)) {
    route = null;
    removed.push('route');
  }
  if (instructions !== null && !textNumbersSupported(instructions, evidence)) {
    instructions = null;
    removed.push('instructions');
  }
  return { med: { ...med, brand, dose, frequency, duration, route, instructions }, removed };
}
