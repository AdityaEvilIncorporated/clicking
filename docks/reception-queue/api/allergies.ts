import type { Allergy } from '@clinic-os/schemas';

const key = (substance: string) => substance.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * The list to save when reception changed a returning patient's allergies (T-120). The front desk
 * edits names only, so an allergy that is still listed keeps every detail on record, and a reaction
 * or severity is replaced only by a new one, never by nothing. Plain code on purpose (AGENTS A1.3).
 */
export function keepAllergyDetails(
  onRecord: readonly Allergy[],
  listed: readonly Allergy[],
): Allergy[] {
  const wanted = new Map(listed.map((a) => [key(a.substance), a]));
  const known = new Set(onRecord.map((a) => key(a.substance)));
  const kept = onRecord.flatMap((a) => {
    const now = wanted.get(key(a.substance));
    if (!now) return [];
    return [{ ...a, reaction: now.reaction ?? a.reaction, severity: now.severity ?? a.severity }];
  });
  return [...kept, ...[...wanted].filter(([k]) => !known.has(k)).map(([, a]) => a)];
}
