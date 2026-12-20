// Step 3 port: the drug master matcher. Production uses T-008's `matchDrug` through
// `createDbDrugMatcher` (@clinic-os/scribe/db); evals and unit tests use `createListMatcher`.
import type { Schedule } from '@clinic-os/safety';
import { baseKey } from './tokens';

export type MatchBand = 'GREEN' | 'AMBER' | 'RED';

/** The drug master fields the scribe needs (never from the LLM, D-007). */
export interface MasterDrug {
  /** drugs_master.id, or null for a list-only entry (evals). */
  id: string | null;
  brand: string;
  /** Display salt string, e.g. "Paracetamol 650 mg". Null when the source has none (evals list). */
  genericSalt: string | null;
  strength: string | null;
  form: string | null;
  schedule: Schedule | null;
  ingredients: readonly { salt: string; strength_mg: number | null }[];
  drugClasses: readonly string[];
}

export interface DrugCandidate {
  drug: MasterDrug;
  score: number;
  band: MatchBand;
}

export interface DrugMatcher {
  /** Best first, deterministic, at most `limit`. */
  match(text: string, limit: number): Promise<DrugCandidate[]>;
}

/* pg_trgm-style similarity (words padded with two leading spaces and one trailing). */
function trigrams(text: string): Set<string> {
  const out = new Set<string>();
  for (const word of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (word === '') continue;
    const padded = `  ${word} `;
    for (let i = 0; i + 3 <= padded.length; i += 1) out.add(padded.slice(i, i + 3));
  }
  return out;
}

export function trigramSimilarity(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common += 1;
  return common / (ta.size + tb.size - common);
}

const digitsOf = (s: string): string => (s.match(/\d+(?:\.\d+)?/g) ?? []).join(' ');

/**
 * In-memory matcher over a brand list (evals: the synthetic formulary). Same bands as T-008:
 * GREEN = same letters key and agreeing strength; AMBER = close (≥ 0.72); RED otherwise.
 * Entries carry no salts, so generic_salt stays null and no safety alert can fire from them.
 */
export function createListMatcher(entries: readonly (string | MasterDrug)[]): DrugMatcher {
  const drugs: MasterDrug[] = entries.map((e) =>
    typeof e === 'string'
      ? {
          id: null,
          brand: e,
          genericSalt: null,
          strength: null,
          form: null,
          schedule: null,
          ingredients: [],
          drugClasses: [],
        }
      : e,
  );
  return {
    match(text: string, limit: number): Promise<DrugCandidate[]> {
      const qBase = baseKey(text);
      if (qBase === '') return Promise.resolve([]);
      const qDigits = digitsOf(text);
      const out: DrugCandidate[] = [];
      for (const drug of drugs) {
        const sameBase = baseKey(drug.brand) === qBase;
        const sim = sameBase ? 1 : trigramSimilarity(baseKey(drug.brand), qBase);
        if (sim < 0.3) continue;
        const dDigits = digitsOf(drug.brand);
        const strength = qDigits === '' ? (dDigits === '' ? 1 : 0.5) : qDigits === dDigits ? 1 : 0;
        const score = Math.round((0.7 * sim + 0.3 * strength) * 1e4) / 1e4;
        const band: MatchBand =
          sameBase && strength === 1 ? 'GREEN' : score >= 0.72 ? 'AMBER' : 'RED';
        out.push({ drug, score, band });
      }
      out.sort((a, b) => b.score - a.score || a.drug.brand.localeCompare(b.drug.brand, 'en'));
      return Promise.resolve(out.slice(0, limit));
    },
  };
}
