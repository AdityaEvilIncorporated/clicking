// Deterministic clinical-safety checks (AGENTS A1.3, D-006, D-015). Pure functions: no LLM, no
// network, no clock, no randomness, and the input is never mutated. Same input → same output.
import { shareAWord, withOneName } from './names';
import type {
  CheckOff,
  SafetyAlert,
  SafetyCode,
  SafetyInput,
  SafetyMed,
  SafetyPatient,
  SafetyRules,
  SafetySeverity,
  SameMedicine,
  UncheckedFact,
} from './types';

export const SEVERITY: Readonly<Record<SafetyCode, SafetySeverity>> = {
  ALLERGY: 'block',
  MAX_DAILY_DOSE: 'block',
  DUPLICATE_SALT: 'warn',
  PEDIATRIC_WEIGHT_MISSING: 'warn',
  NOT_CHECKED: 'warn',
  SCHEDULE_X: 'info',
  SCHEDULE_H1: 'info',
};

/** Output order: block before warn before info, then this code order, then first index. */
const CODE_ORDER: readonly SafetyCode[] = [
  'ALLERGY',
  'MAX_DAILY_DOSE',
  'DUPLICATE_SALT',
  'PEDIATRIC_WEIGHT_MISSING',
  'NOT_CHECKED',
  'SCHEDULE_X',
  'SCHEDULE_H1',
];

/** Children below this age need a recorded weight for liquid oral forms (docs/05 §3). */
export const PEDIATRIC_AGE_YEARS = 12;

/** Lower case, trimmed, inner whitespace collapsed. `"  Clavulanic   Acid "` → `"clavulanic acid"`. */
export function normalizeTerm(s: string): string {
  return withOneName(s.trim().replace(/\s+/g, ' ').toLowerCase());
}

const isPositive = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n > 0;

/** Rounds to 6 decimals so float noise (0.1 + 0.2) can't push an exact limit over. */
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/** Distinct normalised salts of one medicine, in first-seen order. */
function saltsOf(med: SafetyMed): string[] {
  return [...new Set(med.salts.map((s) => normalizeTerm(s.salt)).filter((s) => s !== ''))];
}

const NO_RULES: SafetyRules = { max_daily_mg: {}, allergy_map: {} };

/** Which salts are one medicine, and which of those have strengths that add up (T-128). */
function sameMedicines(rules: SafetyRules) {
  const entries = new Map<string, SameMedicine>();
  for (const [salt, same] of Object.entries(rules.same_medicine ?? {})) {
    entries.set(normalizeTerm(salt), { ...same, main: normalizeTerm(same.main) });
  }
  return {
    /** The medicine a salt belongs to: its group's main name, or itself. */
    medicineOf: (salt: string): string => entries.get(salt)?.main ?? salt,
    /** What its mg are added to: the main name only when the strengths were signed as equal. */
    doseKeyOf: (salt: string): string => {
      const same = entries.get(salt);
      return same?.strengths_added ? same.main : salt;
    },
    /** Every name and allergy group an allergy to this salt may be recorded under. */
    allergyTermsOf: (salt: string): string[] => {
      const main = entries.get(salt)?.main;
      if (main === undefined) return [salt];
      const group = [...entries].filter(([, e]) => e.main === main);
      return [
        salt,
        main,
        ...group.flatMap(([name, e]) => [name, ...e.drug_classes.map(normalizeTerm)]),
      ];
    },
  };
}

/** The salt's own name when only that one is meant, else the group's main name. */
const nameFor = (key: string, salts: ReadonlySet<string>): string =>
  salts.size === 1 ? ([...salts][0] ?? key) : key;

function makeAlert(
  code: SafetyCode,
  indexes: number[],
  extra: Omit<SafetyAlert, 'code' | 'severity' | 'indexes'> = {},
): SafetyAlert {
  return { code, severity: SEVERITY[code], indexes, ...extra };
}

// ───────────── Allergy (block) ─────────────

function allergyIndex(rules: SafetyRules): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const [allergen, covers] of Object.entries(rules.allergy_map)) {
    const key = normalizeTerm(allergen);
    const set = map.get(key) ?? new Set<string>();
    for (const c of covers) set.add(normalizeTerm(c));
    map.set(key, set);
  }
  return map;
}

/**
 * One alert per recorded allergy that hits at least one medicine. An allergy covers itself (a
 * salt, class or brand name) plus everything the allergy map lists for it. A salt also answers to
 * the names and allergy groups of the salts signed as the same medicine.
 */
export function checkAllergies(
  patient: SafetyPatient,
  meds: readonly SafetyMed[],
  rules: SafetyRules,
): SafetyAlert[] {
  const index = allergyIndex(rules);
  const { allergyTermsOf } = sameMedicines(rules);
  const allergens = [...new Set(patient.allergies.map(normalizeTerm).filter((a) => a !== ''))];
  const alerts: SafetyAlert[] = [];
  for (const allergen of allergens) {
    const covered = new Set(index.get(allergen) ?? []);
    covered.add(allergen);
    const hits: number[] = [];
    meds.forEach((med, i) => {
      const terms = [
        normalizeTerm(med.brand),
        ...saltsOf(med).flatMap(allergyTermsOf),
        ...med.drug_classes.map(normalizeTerm),
      ];
      if (terms.some((t) => covered.has(t))) hits.push(i);
    });
    if (hits.length > 0) alerts.push(makeAlert('ALLERGY', hits, { allergen }));
  }
  return alerts;
}

// ───────────── Duplicate salt across brands / FDCs (warn) ─────────────

interface MedicineRows {
  rows: number[];
  /** The salts found, by the names they were written with. */
  salts: Set<string>;
}

/** The rows containing each medicine, in first-seen order. Equal salts are one medicine. */
function rowsByMedicine(
  meds: readonly SafetyMed[],
  medicineOf: (salt: string) => string,
): Map<string, MedicineRows> {
  const map = new Map<string, MedicineRows>();
  meds.forEach((med, i) => {
    for (const salt of saltsOf(med)) {
      const key = medicineOf(salt);
      const found = map.get(key) ?? { rows: [], salts: new Set<string>() };
      if (!found.rows.includes(i)) found.rows.push(i);
      found.salts.add(salt);
      map.set(key, found);
    }
  });
  return map;
}

export function checkDuplicateSalts(
  meds: readonly SafetyMed[],
  rules: SafetyRules = NO_RULES,
): SafetyAlert[] {
  const alerts: SafetyAlert[] = [];
  for (const [key, { rows, salts }] of rowsByMedicine(meds, sameMedicines(rules).medicineOf)) {
    if (rows.length > 1) {
      alerts.push(makeAlert('DUPLICATE_SALT', rows, { salt: nameFor(key, salts) }));
    }
  }
  return alerts;
}

// ───────────── Max daily dose, summed across brands (block) ─────────────

function positiveLimitMap(
  source: Readonly<Record<string, number>> | undefined,
): Map<string, number> {
  const map = new Map<string, number>();
  if (source === undefined) return map;
  for (const [salt, limit] of Object.entries(source)) {
    if (!isPositive(limit)) continue;
    const key = normalizeTerm(salt);
    const prev = map.get(key);
    // Two spellings of one salt: keep the stricter limit.
    map.set(key, prev === undefined ? limit : Math.min(prev, limit));
  }
  return map;
}

/** The daily limits. Salts whose strengths were signed as equal share the strictest one. */
export function doseLimits(rules: SafetyRules) {
  const { doseKeyOf } = sameMedicines(rules);
  const byKey = new Map<string, number>();
  for (const [salt, limit] of positiveLimitMap(rules.max_daily_mg)) {
    const key = doseKeyOf(salt);
    byKey.set(key, Math.min(limit, byKey.get(key) ?? limit));
  }
  return { byKey, of: (salt: string) => byKey.get(doseKeyOf(normalizeTerm(salt))) };
}

function resolveRowAdmins(med: SafetyMed, isSos: boolean): number | null {
  const base = isPositive(med.admins_per_day) ? med.admins_per_day : null;
  if (!isSos || !isPositive(med.max_admins_per_day)) return base;
  return base === null ? med.max_admins_per_day : Math.max(base, med.max_admins_per_day);
}

/**
 * mg/day per salt = strength × units per administration × administrations per day, summed over
 * every row that contains the salt, or one whose strengths were signed as equal. A row whose
 * strength, units or frequency is unknown adds nothing (no claim is made from a guess), but rows
 * that are known still count.
 *
 * For SOS/PRN rows (`is_sos: true`), an explicit ceiling is used when present (`max_admins_per_day`
 * on the row, or curated `rules.max_sos_admins_per_day` per salt). If no ceiling is provided, no
 * frequency is invented; only a single administration that alone exceeds `max_daily_mg` is flagged.
 */
export function checkMaxDailyDose(meds: readonly SafetyMed[], rules: SafetyRules): SafetyAlert[] {
  const { doseKeyOf } = sameMedicines(rules);
  const limits = doseLimits(rules).byKey;
  const sosCeilings = positiveLimitMap(rules.max_sos_admins_per_day);
  const totals = new Map<
    string,
    { mg: number; rows: number[]; salts: Set<string>; hasSos: boolean }
  >();
  meds.forEach((med, i) => {
    if (!isPositive(med.units_per_admin)) return;
    const isSos = med.is_sos === true;
    const rowAdmins = resolveRowAdmins(med, isSos);
    const mgByKey = new Map<string, number>();
    const saltsByKey = new Map<string, string[]>();
    for (const s of med.salts) {
      const salt = normalizeTerm(s.salt);
      const key = doseKeyOf(salt);
      const limit = limits.get(key);
      if (limit === undefined || !isPositive(s.strength_mg)) continue;
      let admins = rowAdmins;
      if (admins === null && isSos) {
        const curated = sosCeilings.get(salt);
        if (curated !== undefined) {
          admins = curated;
        } else if (round6(s.strength_mg * med.units_per_admin) > limit) {
          admins = 1;
        }
      }
      if (admins === null) continue;
      mgByKey.set(key, (mgByKey.get(key) ?? 0) + s.strength_mg * med.units_per_admin * admins);
      saltsByKey.set(key, [...(saltsByKey.get(key) ?? []), salt]);
    }
    for (const [key, mg] of mgByKey) {
      const t = totals.get(key) ?? { mg: 0, rows: [], salts: new Set<string>(), hasSos: false };
      for (const salt of saltsByKey.get(key) ?? []) t.salts.add(salt);
      t.mg += mg;
      t.rows.push(i);
      if (isSos) t.hasSos = true;
      totals.set(key, t);
    }
  });
  const alerts: SafetyAlert[] = [];
  for (const [key, t] of totals) {
    const limit = limits.get(key);
    const total = round6(t.mg);
    if (limit !== undefined && total > limit) {
      alerts.push(
        makeAlert('MAX_DAILY_DOSE', t.rows, {
          salt: nameFor(key, t.salts),
          total_mg: total,
          limit_mg: limit,
          ...(t.hasSos ? { includes_sos: true } : {}),
        }),
      );
    }
  }
  return alerts;
}

// ───────────── Paediatric weight (warn) ─────────────

const NON_ORAL_DROPS = /\b(eye|ear|nasal|nose|ophthalmic|otic)\b/;

/** Liquid oral forms dosed by weight in children: syrups, suspensions, elixirs and oral drops. */
export function isPediatricLiquid(form: string | null): boolean {
  if (form === null) return false;
  const f = normalizeTerm(form);
  if (/\b(syrup|suspension|elixir)\b/.test(f)) return true;
  return /\bdrops?\b/.test(f) && !NON_ORAL_DROPS.test(f);
}

export function checkPediatricWeight(
  patient: SafetyPatient,
  meds: readonly SafetyMed[],
): SafetyAlert[] {
  const age = patient.age_years;
  const isChild =
    typeof age === 'number' && Number.isFinite(age) && age >= 0 && age < PEDIATRIC_AGE_YEARS;
  if (!isChild || isPositive(patient.weight_kg)) return [];
  const rows = meds.flatMap((m, i) => (isPediatricLiquid(m.form) ? [i] : []));
  return rows.length > 0 ? [makeAlert('PEDIATRIC_WEIGHT_MISSING', rows)] : [];
}

// ───────────── Schedule H1 / X tags (info) ─────────────

export function checkSchedules(meds: readonly SafetyMed[]): SafetyAlert[] {
  const alerts: SafetyAlert[] = [];
  for (const [schedule, code] of [
    ['X', 'SCHEDULE_X'],
    ['H1', 'SCHEDULE_H1'],
  ] as const) {
    const rows = meds.flatMap((m, i) => (m.schedule === schedule ? [i] : []));
    if (rows.length > 0) alerts.push(makeAlert(code, rows));
  }
  return alerts;
}

// ───────────── Not checked (warn) ─────────────

const UNCHECKED_ORDER: readonly UncheckedFact[] = ['allergy', 'dose', 'schedule', 'same_medicine'];

/** Nobody said what is in the medicine, so nothing about it can be checked (D-057). */
export const CONTENT_UNKNOWN: readonly UncheckedFact[] = UNCHECKED_ORDER;

/**
 * Rows that hold one medicine under names whose strengths nobody signed as equal. Each name is
 * still checked against its own limit, but the day's total of the medicine is not known (T-128).
 */
function rowsNotAddedUp(meds: readonly SafetyMed[], rules: SafetyRules): Set<number> {
  const { medicineOf, doseKeyOf } = sameMedicines(rules);
  const limits = doseLimits(rules);
  const out = new Set<number>();
  for (const { rows, salts } of rowsByMedicine(meds, medicineOf).values()) {
    const separate = new Set([...salts].map(doseKeyOf)).size > 1;
    if (separate && [...salts].some((s) => limits.of(s) !== undefined)) {
      for (const i of rows) out.add(i);
    }
  }
  return out;
}

/** One alert per medicine with an unconfirmed fact, so silence always means checked. */
export function checkUnchecked(
  meds: readonly SafetyMed[],
  rules: SafetyRules = NO_RULES,
): SafetyAlert[] {
  const notAddedUp = rowsNotAddedUp(meds, rules);
  return meds.flatMap((med, i) => {
    const facts = UNCHECKED_ORDER.filter(
      (f) => med.unchecked?.includes(f) || (f === 'dose' && notAddedUp.has(i)),
    );
    return facts.length > 0 ? [makeAlert('NOT_CHECKED', [i], { not_checked: facts })] : [];
  });
}

/**
 * Two rows whose substance names share a word, while no pharmacist has said whether they are one
 * medicine (T-128): amlodipine in one, amlodipine besylate in the other. It is a note for the
 * doctor, who decides. Names that were signed as equal are a duplicate, and names signed with two
 * different main names are two medicines, so neither gets the note.
 */
export function checkAlikeNames(
  meds: readonly SafetyMed[],
  rules: SafetyRules = NO_RULES,
): SafetyAlert[] {
  const signed = new Set(Object.keys(rules.same_medicine ?? {}).map(normalizeTerm));
  const { medicineOf } = sameMedicines(rules);
  const settled = (a: string, b: string): boolean =>
    medicineOf(a) === medicineOf(b) || (signed.has(a) && signed.has(b));
  const salts = meds.map(saltsOf);
  const alerts: SafetyAlert[] = [];
  for (const [i, mine] of salts.entries()) {
    for (const [j, others] of salts.entries()) {
      if (j <= i) continue;
      const alike = mine.flatMap((a) =>
        others.filter((b) => !settled(a, b) && shareAWord(a, b)).flatMap((b) => [a, b]),
      );
      if (alike.length > 0) {
        const names = [...new Set(alike)];
        alerts.push(makeAlert('NOT_CHECKED', [i, j], { not_checked: ['same_medicine'], names }));
      }
    }
  }
  return alerts;
}

/**
 * What stays unchecked for a medicine that is not in the medicine list and was typed by hand. Its
 * name and salts are still compared with the patient's allergies, but its allergy group and legal
 * schedule are unknown. The daily dose is checked only if every salt has a strength and a limit.
 * Without a salt nothing is checked, not even whether it is in the prescription twice.
 */
export function uncheckedWhenTyped(salts: SafetyMed['salts'], rules: SafetyRules): UncheckedFact[] {
  if (salts.length === 0) return [...CONTENT_UNKNOWN];
  const limits = doseLimits(rules);
  const doseChecked = salts.every(
    (s) => isPositive(s.strength_mg) && limits.of(s.salt) !== undefined,
  );
  return doseChecked ? ['allergy', 'schedule'] : ['allergy', 'dose', 'schedule'];
}

// ───────────── Checks switched off for the clinic (D-067) ─────────────

const CHECK_OF_CODE: Readonly<Partial<Record<SafetyCode, CheckOff>>> = {
  ALLERGY: 'allergy',
  MAX_DAILY_DOSE: 'max_dose',
  DUPLICATE_SALT: 'duplicate',
  SCHEDULE_H1: 'schedule',
  SCHEDULE_X: 'schedule',
};
const CHECK_OF_FACT: Readonly<Record<UncheckedFact, CheckOff>> = {
  allergy: 'allergy',
  dose: 'max_dose',
  schedule: 'schedule',
  same_medicine: 'duplicate',
};

/**
 * The alert without what a switched-off check would have said. The page names those checks once,
 * for the whole prescription, so NOT_CHECKED does not repeat them for every medicine.
 */
function withoutOff(alert: SafetyAlert, off: ReadonlySet<CheckOff>): SafetyAlert[] {
  const check = CHECK_OF_CODE[alert.code];
  if (check && off.has(check)) return [];
  if (!alert.not_checked) return [alert];
  const left = alert.not_checked.filter((fact) => !off.has(CHECK_OF_FACT[fact]));
  return left.length > 0 ? [{ ...alert, not_checked: left }] : [];
}

// ───────────── Entry point ─────────────

const SEVERITY_RANK: Readonly<Record<SafetySeverity, number>> = { block: 0, warn: 1, info: 2 };

/** Tie-break text: the salt or allergen (an alert has at most one; join skips undefined). */
const label = (a: SafetyAlert): string => [a.salt, a.allergen].join('');

function compareAlerts(a: SafetyAlert, b: SafetyAlert): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    CODE_ORDER.indexOf(a.code) - CODE_ORDER.indexOf(b.code) ||
    Math.min(...a.indexes) - Math.min(...b.indexes) ||
    label(a).localeCompare(label(b), 'en')
  );
}

/**
 * Runs every deterministic check on a draft prescription. A clean prescription returns `[]`
 * (silence = verified, except for the checks in `off`). Alerts come sorted: block, warn, info.
 */
export function runSafetyChecks(input: SafetyInput): SafetyAlert[] {
  const { patient, medications: meds, rules } = input;
  const off = new Set(input.off);
  return [
    ...checkAllergies(patient, meds, rules),
    ...checkMaxDailyDose(meds, rules),
    ...checkDuplicateSalts(meds, rules),
    ...checkPediatricWeight(patient, meds),
    ...checkUnchecked(meds, rules),
    ...checkAlikeNames(meds, rules),
    ...checkSchedules(meds),
  ]
    .flatMap((alert) => withoutOff(alert, off))
    .sort(compareAlerts);
}

/** True when any alert blocks `Approve, Print & Send` (until the doctor overrides with a reason). */
export function hasBlockingAlert(alerts: readonly SafetyAlert[]): boolean {
  return alerts.some((a) => a.severity === 'block');
}

/**
 * Warnings the doctor must answer before approval: remove the medicine or type a reason (D-044).
 * Every blocking one, and a duplicate salt, which stays severity `warn` (D-015).
 */
export function needsOverrideReason(alert: SafetyAlert): boolean {
  return alert.severity === 'block' || alert.code === 'DUPLICATE_SALT';
}
