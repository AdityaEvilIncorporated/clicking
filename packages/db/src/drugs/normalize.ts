// Pure helpers for the drug matcher (T-008, docs/05 §2). No database, no clock.

/** Dosage-form and unit words dropped from a spoken drug name before matching. Whole tokens only. */
export const NOISE_WORDS: ReadonlySet<string> = new Set([
  'tab',
  'tabs',
  'tablet',
  'tablets',
  'cap',
  'caps',
  'capsule',
  'capsules',
  'syp',
  'syrup',
  'susp',
  'suspension',
  'inj',
  'injection',
  'drop',
  'drops',
  'mg',
  'mcg',
  'ml',
  'gm',
]);

export interface DrugQuery {
  /** Matcher key: lower-case letters and digits, noise words removed. Same rule as `app.drug_key`. */
  key: string;
  /** The last number spoken (`625` in "augmentin 625"), or null. */
  strength: number | null;
  /** The number was said in grams ("1 g", "1g"). `strength` is then in mg. */
  inGrams?: true;
}

/**
 * "Tab. Dolo 650 mg" → { key: 'dolo650', strength: 650 }; "Pan - D" → { key: 'pand', strength: null }.
 * Numbers glued to a unit ("500mg") are split first. "1g" and "1 gram" are 1000 mg.
 */
export function normalizeDrugQuery(text: string): DrugQuery {
  const tokens = text
    .toLowerCase()
    .replace(/(\d)(mg|mcg|ml|gm|g|grams?)\b/g, '$1 $2')
    .split(/[^a-z0-9.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t !== '');
  const isNumber = (t = ''): boolean => /^\d+(\.\d+)?$/.test(t);
  // A "g" is a unit only behind a number: "Tab G 5" keeps it.
  const isGram = (i: number): boolean =>
    /^(g|gm|grams?)$/.test(tokens[i] ?? '') && isNumber(tokens[i - 1]);
  const kept = tokens.filter((t, i) => !NOISE_WORDS.has(t) && !isGram(i));
  const at = tokens.map((t) => isNumber(t)).lastIndexOf(true);
  const said = at < 0 ? null : Number(tokens[at]);
  return {
    key: kept.join('').replace(/[^a-z0-9]+/g, ''),
    strength: said !== null && isGram(at + 1) ? round(said * 1000) : said,
    ...(isGram(at + 1) ? { inGrams: true as const } : {}),
  };
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

/** The amounts in mg that a text names in mg or g: "1 g + 500 mg/5 mL" → [1000, 500]. */
export function mgIn(text: string | null): number[] {
  return [...(text ?? '').matchAll(/(\d+(?:\.\d+)?)\s*(mg|gm?)(?![a-z])/gi)].map((m) =>
    round(Number(m[1]) * (m[2]?.toLowerCase() === 'mg' ? 1 : 1000)),
  );
}

/**
 * What doctors say for a combination: "500 mg + 125 mg" → 625. null unless every one of its
 * substances has an amount in mg or g, all in the same quantity ("/5 mL").
 */
export function sumOfStrengths(strength: string | null, substances: number): number | null {
  const parts = (strength ?? '').split('+').map((p) => p.trim());
  if (substances < 2 || parts.length !== substances) return null;
  const read = parts.map((p) => /^\d+(?:\.\d+)?\s*(?:mg|gm?)(\/.*)?$/i.exec(p));
  if (read.some((m) => m === null || m[1] !== read[0]?.[1])) return null;
  return round(parts.reduce((sum, p) => sum + (mgIn(p.replace(/\/.*/, ''))[0] ?? 0), 0));
}

/** How a list may write the number that was said: 500 → "500 mg", "0.5 g", "500 mcg", ... */
export function writtenStrengths(q: DrugQuery): string[] {
  if (q.strength === null) return [];
  const mg = [`${q.strength} mg`, `${round(q.strength / 1000)} g`];
  return q.inGrams ? mg : [...mg, ...['mcg', 'microgram', 'iu'].map((u) => `${q.strength} ${u}`)];
}

/** The words of a spoken name without its numbers and units: "Tab metformin 500" → "metformin". */
export function wordsOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/\d[\d.,]*\s*(mg|mcg|ml|gm?|grams?|iu)?\b/g, ' ')
    .split(/[^a-z]+/)
    .filter((t) => t !== '' && !NOISE_WORDS.has(t))
    .join(' ');
}

/** Every number in a text: "Glycomet GP 2" → [2], "500 mg + 125 mg" → [500, 125]. */
export function numbersIn(text: string | null): number[] {
  return (text?.match(/\d+(\.\d+)?/g) ?? []).map(Number);
}
