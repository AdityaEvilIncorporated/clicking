import type { RxDraft, RxDraftDrug } from '@clinic-os/schemas';

/*
 * Doses copied from an earlier visit (T-144). The draft keeps the places of the medicines whose
 * dose the doctor has not confirmed yet. Plain comparison, no AI.
 */

const clean = (text: string | null): string => (text ?? '').trim().toLowerCase();
const doseOf = (m: RxDraftDrug): string => JSON.stringify([clean(m.dose), m.frequency, m.duration]);
const nameOf = (m: RxDraftDrug): string => JSON.stringify([clean(m.brand), clean(m.generic_salt)]);

/** Places that exist in this prescription, each once and in order. */
export const placesIn = (rx: RxDraft, indexes: readonly number[]): number[] =>
  [...new Set(indexes)].filter((i) => i < rx.medications.length).sort((a, b) => a - b);

/**
 * Where the copied doses of `saved` that are still open stand in `next`. A removed medicine is gone,
 * and one with a new dose, frequency or duration counts as confirmed, like on the screen. A new name
 * alone does not confirm the dose.
 */
export function openCopiedDoses(saved: RxDraft, open: readonly number[], next: RxDraft): number[] {
  const found = new Set<number>();
  for (const place of placesIn(saved, open)) {
    const copied = saved.medications[place];
    if (!copied) continue;
    const same = next.medications.findIndex(
      (m, i) => !found.has(i) && nameOf(m) === nameOf(copied) && doseOf(m) === doseOf(copied),
    );
    if (same >= 0) {
      found.add(same);
      continue;
    }
    const renamed = next.medications[place];
    if (
      renamed &&
      next.medications.length === saved.medications.length &&
      doseOf(renamed) === doseOf(copied)
    ) {
      found.add(place);
    }
  }
  return [...found].sort((a, b) => a - b);
}
