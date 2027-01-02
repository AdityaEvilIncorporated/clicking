// Public types of @clinic-os/safety (T-008). The shape is fixed by tests/locked/T-008.

/** Legal schedule under the Drugs and Cosmetics Rules, 1945. `OTC` = not scheduled. */
export type Schedule = 'OTC' | 'H' | 'H1' | 'X';

/** One active ingredient of a brand, per unit (tablet, capsule, ml …) as the brand is sold. */
export interface SaltDose {
  salt: string;
  /** mg per unit. `null` = unknown, so no max-dose claim is made for it. */
  strength_mg: number | null;
}

/**
 * A check that had nothing to work with for a medicine (T-057): nobody confirmed its allergy group,
 * its highest daily dose or its legal schedule. The other checks still run.
 */
export type UncheckedFact = 'allergy' | 'dose' | 'schedule' | 'same_medicine';

/** One medicine row of the draft prescription, decomposed by the drug master (never by an LLM). */
export interface SafetyMed {
  brand: string;
  salts: readonly SaltDose[];
  schedule: Schedule;
  drug_classes: readonly string[];
  /** Dosage form as written in the drug master (`tablet`, `syrup`, `oral drops` …). */
  form: string | null;
  /** Units per administration (2 tablets = 2). `null` = not spoken yet. */
  units_per_admin: number | null;
  /** Administrations on a dosing day (BD = 2). `null` = unknown (SOS, not spoken). */
  admins_per_day: number | null;
  /** True when prescribed SOS/PRN (as needed). Never guesses a frequency when ceiling is absent. */
  is_sos?: boolean;
  /**
   * Explicit worst-day dosing ceiling for an SOS/PRN row (e.g. "SOS max 4x/day" → 4).
   * Ignored unless positive and finite, or when `is_sos` is not true.
   */
  max_admins_per_day?: number | null;
  /** What nobody has confirmed for this medicine. Raises NOT_CHECKED; changes no other check. */
  unchecked?: readonly UncheckedFact[];
}

export interface SafetyPatient {
  age_years: number | null;
  weight_kg: number | null;
  /** Free-text allergies as recorded: salts, classes (`penicillin`, `nsaids`) or brands. */
  allergies: readonly string[];
}

/**
 * A substance a pharmacist signed as the same medicine as another one, such as a salt and its
 * hydrate (T-128). Never worked out from the names.
 */
export interface SameMedicine {
  /** The one name the whole group goes by. The main substance has an entry with its own name. */
  main: string;
  /** Signed: a mg of this substance counts as a mg of `main` towards the daily limit. */
  strengths_added: boolean;
  /** Every allergy group signed for any substance of the group. */
  drug_classes: readonly string[];
}

/** Curated, pharmacist-reviewed rule tables (D-015). Keys are matched case- and space-insensitively. */
export interface SafetyRules {
  /** Adult maximum mg per day, by salt. Salts not listed get no max-dose check. */
  max_daily_mg: Readonly<Record<string, number>>;
  /** Allergen → the drug classes or salts it covers. */
  allergy_map: Readonly<Record<string, readonly string[]>>;
  /** Optional curated worst-day SOS/PRN administration ceiling, by salt. */
  max_sos_admins_per_day?: Readonly<Record<string, number>>;
  /** Substances signed as equal, by salt. A salt not listed is a medicine of its own. */
  same_medicine?: Readonly<Record<string, SameMedicine>>;
}

/** A check that is switched off for the clinic (D-067). A missing dose is not checked here. */
export type CheckOff = 'allergy' | 'duplicate' | 'max_dose' | 'schedule' | 'missing_dose';

export interface SafetyInput {
  patient: SafetyPatient;
  medications: readonly SafetyMed[];
  rules: SafetyRules;
  /** Left out: every check runs. */
  off?: readonly CheckOff[];
}

export type SafetyCode =
  | 'ALLERGY'
  | 'MAX_DAILY_DOSE'
  | 'DUPLICATE_SALT'
  | 'PEDIATRIC_WEIGHT_MISSING'
  | 'NOT_CHECKED'
  | 'SCHEDULE_H1'
  | 'SCHEDULE_X';

/** D-015: `block` disables Approve until the doctor overrides with a reason; `warn` and `info` don't. */
export type SafetySeverity = 'block' | 'warn' | 'info';

export interface SafetyAlert {
  code: SafetyCode;
  severity: SafetySeverity;
  /** Indexes into `medications`, ascending. */
  indexes: number[];
  /** The salt concerned (DUPLICATE_SALT, MAX_DAILY_DOSE), normalised to lower case. */
  salt?: string;
  /** The patient's allergy that matched (ALLERGY), normalised to lower case. */
  allergen?: string;
  /** MAX_DAILY_DOSE: mg per day from the rows with known units and frequency. */
  total_mg?: number;
  /** MAX_DAILY_DOSE: the limit from the rules table. */
  limit_mg?: number;
  /** MAX_DAILY_DOSE: true when at least one contributing row is SOS/PRN. */
  includes_sos?: boolean;
  /** NOT_CHECKED: the checks that had nothing to work with, always in the same order. */
  not_checked?: UncheckedFact[];
  /** NOT_CHECKED for 'same_medicine': the substance names that look alike, by row. */
  names?: string[];
}
