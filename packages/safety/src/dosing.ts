// From the written dose and frequency to numbers for the max-daily-dose check (T-008, T-128).
// Deterministic text rules, no guessing: what can't be read is counted as before and said so.
import { doseLimits } from './checks';
import { adminsPerDay } from './frequency';
import type { SafetyMed, SafetyRules } from './types';

/**
 * Units per administration from a dose text ("1 tablet" -> 1, "0.5 tab" -> 0.5). Returns null for
 * mass/concentration strings (e.g. "500 mg", "1 g") so strength numbers are never multiplied as
 * tablet counts in MAX_DAILY_DOSE checks (AGENTS A1.3).
 */
export function parseUnitsPerAdmin(dose: string | null): number | null {
  if (!dose) return null;
  const s = dose.trim().toLowerCase();
  if (/\b(mg|mcg|ug|g|gm|iu|%)\b/i.test(s)) return null;
  if (s === 'half' || s.startsWith('half ')) return 0.5;
  const m = /^(\d+(?:\.\d+)?)/.exec(s);
  if (!m?.[1]) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const isPattern = (frequency: string): boolean => frequency.includes('-');

/**
 * `(units_per_admin, admins_per_day)` for the max-daily-dose check. For `n-n-n` patterns (`2-0-2`,
 * `0.5-0-0.5`) `adminsPerDay` already sums the daily units, so `units_per_admin` MUST be 1.
 */
export function resolveDosing(
  dose: string | null,
  frequency: string | null,
): Pick<SafetyMed, 'units_per_admin' | 'admins_per_day'> {
  return {
    units_per_admin: frequency && isPattern(frequency) ? 1 : parseUnitsPerAdmin(dose),
    admins_per_day: frequency ? adminsPerDay(frequency) : null,
  };
}

/**
 * "500 mg" of a 500 mg tablet -> 1. Only for a tablet with one salt of known strength, and only
 * when the amount is a whole or half number of tablets. Anything else -> null.
 */
function tabletsFromMg(dose: string, med: Pick<SafetyMed, 'salts' | 'form'>): number | null {
  const mg = /^(\d+(?:\.\d+)?)\s*mg$/i.exec(dose.trim())?.[1];
  const [salt, ...others] = med.salts;
  if (mg === undefined || !salt?.strength_mg || others.length > 0) return null;
  if (!/\btablets?\b/i.test(med.form ?? '')) return null;
  const halves = Math.round((Number(mg) / salt.strength_mg) * 2e6) / 1e6;
  return halves > 0 && Number.isInteger(halves) ? halves / 2 : null;
}

/** True when the text holds one amount: not "1-2 tablets" or "1 tablet (650)". */
const isOneAmount = (dose: string): boolean => !/\d/.test(dose.trim().replace(/^\d+(\.\d+)?/, ''));

/**
 * True when what is written can't be turned into the day's amount with certainty. A dose or
 * frequency that is still empty is not unclear: it is missing, and Approve refuses it.
 */
function isUnclear(dose: string | null, frequency: string | null, units: number | null): boolean {
  if (frequency && adminsPerDay(frequency) === null) return true;
  if (!dose?.trim()) return false;
  if (units === null || !isOneAmount(dose)) return true;
  if (!frequency || !isPattern(frequency)) return false;
  // The pattern's own figures are counted. "2 tablets, 1-0-1" may mean two each time, which is
  // more than that count; "2 tablets, 2-0-2" and "1 tablet, 1-0-1" have one meaning.
  return units > 1 && frequency.split('-').some((n) => Number(n) > 0 && Number(n) !== units);
}

/**
 * The medicine with its written dose and frequency as numbers. When they can't be added up and one
 * of its salts has a daily limit, the dose counts as not checked (T-128). It only adds: a dose that
 * is counted in part still counts, so it can still block.
 */
export function withDosing(
  med: SafetyMed,
  dose: string | null,
  frequency: string | null,
  rules: SafetyRules,
): SafetyMed {
  // mg first: parseUnitsPerAdmin takes "500mg", without a space, for 500 units.
  const written = tabletsFromMg(dose ?? '', med) ?? parseUnitsPerAdmin(dose);
  const limits = doseLimits(rules);
  // Without a limit there is nothing to add up to: the dose is already open, or signed as "none".
  const open =
    isUnclear(dose, frequency, written) && med.salts.some((s) => limits.of(s.salt) !== undefined);
  return {
    ...med,
    ...resolveDosing(dose, frequency),
    ...(frequency && isPattern(frequency) ? {} : { units_per_admin: written }),
    ...(open ? { unchecked: [...new Set([...(med.unchecked ?? []), 'dose' as const])] } : {}),
  };
}
