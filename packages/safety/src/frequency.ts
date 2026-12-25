// Administrations on a dosing day, from the Rx frequency contract (D-007, @clinic-os/schemas).
// Used only to feed the max-daily-dose check, so every value is the WORST dosing day:
// ALT_DAY, WEEKLY and MONTHLY count as 1 on the day they are taken. SOS has no fixed count, so it
// returns null and the max-dose check makes no claim from a guess.

const CODES: Readonly<Record<string, number | null>> = {
  OD: 1,
  BD: 2,
  TDS: 3,
  QID: 4,
  HS: 1,
  STAT: 1,
  SOS: null,
  Q4H: 6,
  Q6H: 4,
  Q8H: 3,
  Q12H: 2,
  ALT_DAY: 1,
  WEEKLY: 1,
  MONTHLY: 1,
};

const PATTERN = /^\d+(\.5)?(-\d+(\.5)?){2,3}$/;

const SOS_CODES: ReadonlySet<string> = new Set(['SOS', 'PRN']);

/** True when `frequency` denotes an as-needed (`SOS` or `PRN`) prescription. */
export function isSosFrequency(frequency: string | null): boolean {
  if (frequency === null) return false;
  return SOS_CODES.has(frequency.trim().toUpperCase());
}

/**
 * Administrations on a dosing day, preserving `adminsPerDay` behavior for scheduled codes while
 * allowing an explicit positive worst-day ceiling for `SOS`/`PRN` rows. Never guesses a ceiling.
 */
export function sosAdminsPerDay(
  frequency: string | null,
  maxAdminsPerDay?: number | null,
): number | null {
  if (!isSosFrequency(frequency)) return adminsPerDay(frequency);
  return typeof maxAdminsPerDay === 'number' &&
    Number.isFinite(maxAdminsPerDay) &&
    maxAdminsPerDay > 0
    ? maxAdminsPerDay
    : null;
}

/**
 * `"BD"` → 2, `"1-0-1"` → 2 (units per day from the pattern), `"0.5-0-0.5"` → 1, `"SOS"` → null.
 * Unknown text → null. For an n-n-n pattern the figures are units, so pair it with
 * `units_per_admin: 1`.
 */
export function adminsPerDay(frequency: string | null): number | null {
  if (frequency === null) return null;
  const f = frequency.trim().toUpperCase();
  if (Object.hasOwn(CODES, f)) return CODES[f] ?? null;
  if (!PATTERN.test(f)) return null;
  const total = f.split('-').reduce((sum, part) => sum + Number(part), 0);
  return total > 0 ? total : null;
}
