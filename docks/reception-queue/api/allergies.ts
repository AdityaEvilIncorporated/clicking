import type { Allergy } from '@clinic-os/schemas';

const key = (substance: string) => substance.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * The list to save when reception changed a returning patient's allergies (T-120). The front desk
 * edits names only, so an allergy that is still listed keeps every detail on record, and a reaction
 * or severity is replaced only by a new one, never by nothing.
 *
 * `shown` holds the names the form showed. An allergy is removed only if it was shown and then taken
 * out, so one that somebody else added in between stays (T-093). Plain code on purpose (AGENTS A1.3).
 */
export function keepAllergyDetails(
  onRecord: readonly Allergy[],
  listed: readonly Allergy[],
  shown: readonly string[],
): Allergy[] {
  const wanted = new Map(listed.map((a) => [key(a.substance), a]));
  const removable = new Set(shown.map(key));
  const known = new Set(onRecord.map((a) => key(a.substance)));
  const kept = onRecord.flatMap((a) => {
    const now = wanted.get(key(a.substance));
    if (!now) return removable.has(key(a.substance)) ? [] : [a];
    return [{ ...a, reaction: now.reaction ?? a.reaction, severity: now.severity ?? a.severity }];
  });
  return [...kept, ...[...wanted].filter(([k]) => !known.has(k)).map(([, a]) => a)];
}
