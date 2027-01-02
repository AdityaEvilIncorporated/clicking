import { z } from 'zod';

/**
 * The prescription checks that a Super Admin may switch off for one clinic (D-067). All are on until
 * then. Patient consent, the doctor's approval, the scribe's accuracy gate and the deletion of
 * recordings are not here on purpose, and the database refuses any other name (control 0049).
 */
export const SWITCHABLE_CHECKS = [
  'allergy',
  'duplicate',
  'max_dose',
  'schedule',
  'missing_dose',
] as const;
export const SwitchableCheckSchema = z.enum(SWITCHABLE_CHECKS);
export type SwitchableCheck = z.infer<typeof SwitchableCheckSchema>;

/** What each one is called, for the admin and for the doctor. */
export const CHECK_NAMES: Readonly<Record<SwitchableCheck, string>> = {
  allergy: 'Allergies',
  duplicate: 'The same medicine twice',
  max_dose: 'Highest daily dose',
  schedule: 'Restricted medicines (Schedule H1 and X)',
  missing_dose: 'Missing dose, frequency or days',
};

/** Reads a saved list. A name that is not known switches nothing off. */
export function readChecksOff(saved: unknown): SwitchableCheck[] {
  const names: readonly unknown[] = Array.isArray(saved) ? saved : [];
  return SWITCHABLE_CHECKS.filter((check) => names.includes(check));
}
