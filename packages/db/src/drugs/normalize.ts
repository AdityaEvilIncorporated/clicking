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
}

/**
 * "Tab. Dolo 650 mg" → { key: 'dolo650', strength: 650 }; "Pan - D" → { key: 'pand', strength: null }.
 * Numbers glued to a unit ("500mg") are split first.
 */
export function normalizeDrugQuery(text: string): DrugQuery {
  const tokens = text
    .toLowerCase()
    .replace(/(\d)(mg|mcg|ml|gm)\b/g, '$1 $2')
    .split(/[^a-z0-9.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t !== '' && !NOISE_WORDS.has(t));
  const numbers = tokens.filter((t) => /^\d+(\.\d+)?$/.test(t)).map(Number);
  return {
    key: tokens.join('').replace(/[^a-z0-9]+/g, ''),
    strength: numbers.length > 0 ? (numbers[numbers.length - 1] ?? null) : null,
  };
}

/** Every number in a text: "Glycomet GP 2" → [2], "500 mg + 125 mg" → [500, 125]. */
export function numbersIn(text: string | null): number[] {
  return (text?.match(/\d+(\.\d+)?/g) ?? []).map(Number);
}
