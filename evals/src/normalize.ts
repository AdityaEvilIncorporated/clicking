import { FrequencySchema, type Duration, type Frequency } from '@clinic-os/schemas';

/*
 * Deterministic normalisers used when comparing a prediction with the gold draft.
 * They only remove formatting differences. They never map one drug to another
 * (a misheard brand must be resolved by the model against the formulary).
 */

/** Whitespace collapsed, trimmed, lower-cased. Used for source_quote verbatim checks. */
export function normText(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** "Pan-D" → "pand", "Glycomet GP 2" → "glycometgp2". */
export function brandKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** "1 Tab" → "1 tablet", "5ml" → "5 ml", "half tablet" → "0.5 tablet". */
export function doseKey(s: string): string {
  return normText(s)
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\b(half|1\/2)\b/g, '0.5')
    .replace(/(\d)\s*(ml|mg|g|mcg|iu)\b/g, '$1 $2')
    .replace(/\b(tabs?|tablets|lozenges?)\b/g, 'tablet')
    .replace(/\b(caps?|capsules)\b/g, 'capsule')
    .replace(/\b(puffs)\b/g, 'puff')
    .replace(/\b(drops)\b/g, 'drop');
}

function normalizeDosePart(s: string): string {
  return doseKey(s)
    .replace(
      /(\d)\s*(l|liters?|litres?|teaspoons?|spoons?|tsps?|sachets?|packets?|cups?)\b/g,
      '$1 $2',
    )
    .replace(/\b(liters?|litres?)\b/g, 'liter')
    .replace(/\b(teaspoons?|spoons?|tsps?)\b/g, 'spoon')
    .replace(/\b(sachets?)\b/g, 'sachet')
    .replace(/\b(packets?)\b/g, 'packet')
    .replace(/\b(cups?)\b/g, 'cup')
    .replace(/\b(?:chewable|effervescent|full)\s+(tablet|capsule)\b/g, '$1')
    .trim();
}

const STRENGTH_RE = /\b(\d+(?:\.\d+)?)\s*(mg|mcg|g|iu|ml|liter)\b/g;
const COUNT_RE = /\b(\d+(?:\.\d+)?)\s*(tablet|capsule|puff|drop|spoon|sachet|packet|cup)\b/g;

function extractQuantities(s: string, re: RegExp): string[] {
  const norm = normalizeDosePart(s);
  const out: string[] = [];
  const copy = new RegExp(re.source, re.flags);
  for (const m of norm.matchAll(copy)) {
    out.push(`${Number(m[1])} ${m[2]}`);
  }
  return out;
}

function addLeadingParts(norm: string, parts: Set<string>): void {
  const trimmed = norm.trim();
  if (!trimmed) return;
  parts.add(trimmed);
  const leadingCount =
    /^(\d+(?:\.\d+)?\s+(?:tablet|capsule|puff|drop|spoon|sachet|packet|cup))\b/.exec(trimmed);
  if (leadingCount?.[1]) {
    parts.add(leadingCount[1]);
  }
  const leadingStrength = /^(\d+(?:\.\d+)?\s+(?:mg|mcg|g|iu|ml|liter))\b/.exec(trimmed);
  if (leadingStrength?.[1]) {
    parts.add(leadingStrength[1]);
  }
}

function doseParts(s: string): string[] {
  const norm = normalizeDosePart(s);
  const parts = new Set<string>();
  const seeds = [norm];
  const paren = /^([^(]+?)\s*\(([^)]+)\)$/.exec(norm);
  if (paren) {
    const outer = (paren[1] ?? '').trim();
    const inner = (paren[2] ?? '').trim();
    if (outer) seeds.push(outer);
    if (inner) seeds.push(inner);
  }
  for (const seed of seeds) {
    addLeadingParts(seed, parts);
    if (seed.includes('/')) {
      for (const piece of seed.split(/\s*\/\s*/)) {
        addLeadingParts(piece, parts);
      }
    }
  }
  return [...parts];
}

function sameQuantitiesByUnit(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || b.length === 0) return true;
  const group = (items: readonly string[]): Map<string, string[]> => {
    const map = new Map<string, string[]>();
    for (const item of items) {
      const [val, unit] = item.split(' ');
      if (!val || !unit) continue;
      const list = map.get(unit) ?? [];
      list.push(val);
      map.set(unit, list);
    }
    return map;
  };
  const ga = group(a);
  const gb = group(b);
  for (const [unit, valsB] of gb) {
    const valsA = ga.get(unit);
    if (!valsA) continue;
    if (valsA.length !== valsB.length || !valsA.every((v, i) => v === valsB[i])) return false;
  }
  return true;
}

/**
 * Deterministic dose equivalence for composite strings like `"650 mg (1 tablet)"` vs `"650 mg"`
 * or `"1 tablet"`, while rejecting conflicting strengths (`500 mg` vs `650 mg`) or counts
 * (`2 tablets` vs `1 tablet`).
 */
export function doseMatches(gold: string, pred: string): boolean {
  if (normalizeDosePart(gold) === normalizeDosePart(pred)) return true;

  const gStrengths = extractQuantities(gold, STRENGTH_RE);
  const pStrengths = extractQuantities(pred, STRENGTH_RE);
  if (!sameQuantitiesByUnit(gStrengths, pStrengths)) return false;

  const gCounts = extractQuantities(gold, COUNT_RE);
  const pCounts = extractQuantities(pred, COUNT_RE);
  if (!sameQuantitiesByUnit(gCounts, pCounts)) return false;

  const gParts = doseParts(gold);
  const pParts = new Set(doseParts(pred));
  return gParts.some((part) => pParts.has(part));
}

const FREQ_EQUIV: Record<string, string> = { BD: '1-0-1', TDS: '1-1-1', QID: '1-1-1-1' };

/** BD ≡ 1-0-1, TDS ≡ 1-1-1, QID ≡ 1-1-1-1. Other codes compare as written. */
export function freqKey(f: Frequency): string {
  return FREQ_EQUIV[f] ?? f;
}

/**
 * Maps human-readable frequency descriptions (e.g. `"three times a day (subah, dopahar, raat)"`)
 * into `FrequencySchema` codes. When `sourceQuote` is supplied for `"once daily at night"`,
 * uses `'HS'` only when bedtime (`sone`/`sote`/`bedtime`) is spoken and `'OD'` otherwise so the
 * ground truth stays consistent with `@clinic-os/scribe` number/cue checks.
 */
export function normalizeFrequencyString(
  raw: string,
  opts: { sourceQuote?: string | null } = {},
): Frequency {
  const trimmed = raw.trim();
  const direct = FrequencySchema.safeParse(trimmed.toUpperCase());
  if (direct.success) return direct.data;
  const patternDirect = FrequencySchema.safeParse(trimmed);
  if (patternDirect.success) return patternDirect.data;

  const lower = normText(trimmed);
  const hourlyMatch = /\bevery\s+(4|6|8|12)\s+hours?\b/.exec(lower);
  if (hourlyMatch?.[1]) {
    return `Q${hourlyMatch[1]}H` as Frequency;
  }
  if (
    /\bsos\b/.test(lower) ||
    /\bafter every loose motion\b/.test(lower) ||
    /\bthroughout the day\b/.test(lower) ||
    /\bwhen\b.*\b(high|pain|fever|occurs)\b/.test(lower)
  ) {
    return 'SOS';
  }
  if (/\bsingle dose\b/.test(lower) || /\bstat\b/.test(lower)) {
    return 'STAT';
  }
  if (/\b(four times|4 times|qid)\b/.test(lower)) {
    return 'QID';
  }
  if (/\b(three times|thrice|3 times|tds)\b/.test(lower)) {
    return 'TDS';
  }
  if (
    /\b(twice|two times|2 times|bd)\b/.test(lower) ||
    /\bbefore sleep and before feeding\b/.test(lower)
  ) {
    return 'BD';
  }
  if (/\b(once a week|weekly)\b/.test(lower)) {
    return 'WEEKLY';
  }
  if (/\b(once a month|monthly)\b/.test(lower)) {
    return 'MONTHLY';
  }
  if (/\balternate day\b/.test(lower)) {
    return 'ALT_DAY';
  }
  if (/\b(at bedtime|bedtime|hs)\b/.test(lower)) {
    return 'HS';
  }
  if (/\bonce daily at night\b/.test(lower)) {
    if (opts.sourceQuote !== undefined) {
      const quote = normText(opts.sourceQuote ?? '');
      return /\b(sone|sote|bedtime|hs)\b/.test(quote) ? 'HS' : 'OD';
    }
    return 'HS';
  }
  if (/\b(once daily|once a day|daily|od)\b/.test(lower)) {
    return 'OD';
  }
  throw new Error(`Unable to normalise frequency string "${raw}" into FrequencySchema`);
}

const UNIT_MAP = {
  day: 'days',
  days: 'days',
  week: 'weeks',
  weeks: 'weeks',
  month: 'months',
  months: 'months',
} as const;

/** Maps human-readable duration strings (e.g. `"3 days"`, `"until loose motions stop"`) into `DurationSchema`. */
export function normalizeDurationString(raw: string): Duration {
  const lower = normText(raw);
  if (lower === 'continue' || /\buntil\b/.test(lower) || /\bongoing\b/.test(lower)) {
    return 'CONTINUE';
  }
  const lead = /^(\d+)\s+(day|days|week|weeks|month|months)\b/.exec(lower);
  if (lead?.[1] && lead[2]) {
    const unit = UNIT_MAP[lead[2] as keyof typeof UNIT_MAP];
    return { value: Number(lead[1]), unit };
  }
  const paren = /\((\d+)\s+(day|days|week|weeks|month|months)\b/.exec(lower);
  if (paren?.[1] && paren[2]) {
    const unit = UNIT_MAP[paren[2] as keyof typeof UNIT_MAP];
    return { value: Number(paren[1]), unit };
  }
  const first = /\bfirst\s+(\d+)\s+(day|days|week|weeks|month|months)\b/.exec(lower);
  if (first?.[1] && first[2]) {
    const unit = UNIT_MAP[first[2] as keyof typeof UNIT_MAP];
    return { value: Number(first[1]), unit };
  }
  throw new Error(`Unable to normalise duration string "${raw}" into DurationSchema`);
}

const UNIT_DAYS = { days: 1, weeks: 7, months: 30 } as const;

/** "1 week" ≡ "7 days". */
export function durationKey(d: Duration): string {
  return d === 'CONTINUE' ? 'CONTINUE' : `${d.value * UNIT_DAYS[d.unit]}d`;
}

export function normalizeFollowUpString(raw: string): {
  after_days: number | null;
  condition: string | null;
} {
  const trimmed = raw.trim();
  const lead = /^(\d+)\s+(day|days|week|weeks|month|months)\b(.*)$/i.exec(trimmed);
  if (lead?.[1] && lead[2]) {
    const unit = UNIT_MAP[lead[2].toLowerCase() as keyof typeof UNIT_MAP];
    const after_days = Number(lead[1]) * UNIT_DAYS[unit];
    const rest = (lead[3] ?? '').trim();
    const paren = /^\((.+)\)$/.exec(rest);
    const condition = (paren?.[1] ?? rest).trim();
    return {
      after_days,
      condition: condition.length > 0 ? condition : null,
    };
  }
  return {
    after_days: null,
    condition: trimmed.length > 0 ? trimmed : null,
  };
}
