import type { Duration, Frequency } from '@clinic-os/schemas';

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
    .replace(/\b(half|1\/2)\b/g, '0.5')
    .replace(/(\d)\s*(ml|mg|g|mcg|iu)\b/g, '$1 $2')
    .replace(/\b(tabs?|tablets)\b/g, 'tablet')
    .replace(/\b(caps?|capsules)\b/g, 'capsule')
    .replace(/\b(puffs)\b/g, 'puff')
    .replace(/\b(drops)\b/g, 'drop');
}

const FREQ_EQUIV: Record<string, string> = { BD: '1-0-1', TDS: '1-1-1', QID: '1-1-1-1' };

/** BD ≡ 1-0-1, TDS ≡ 1-1-1, QID ≡ 1-1-1-1. Other codes compare as written. */
export function freqKey(f: Frequency): string {
  return FREQ_EQUIV[f] ?? f;
}

const UNIT_DAYS = { days: 1, weeks: 7, months: 30 } as const;

/** "1 week" ≡ "7 days". */
export function durationKey(d: Duration): string {
  return d === 'CONTINUE' ? 'CONTINUE' : `${d.value * UNIT_DAYS[d.unit]}d`;
}
