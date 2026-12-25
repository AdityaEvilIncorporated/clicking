// From the written dose and frequency to numbers for the max-daily-dose check (T-008, T-128).
// Deterministic text rules, no guessing: what can't be read is counted as before and said so.
import { doseLimits } from './checks';
import { adminsPerDay } from './frequency';
import type { SafetyMed, SafetyRules } from './types';

/**
 * A text that starts with a strength, with or without a space: "500 mg", "1.5g", "60000IU", "5%",
 * "250-500mg". The groups are the first number, the unit and the rest of the text.
 */
const STRENGTH =
  /^(\d[\d,]*(?:\.\d+)?)(?:\s*(?:-|–|to)\s*\d[\d,]*(?:\.\d+)?)?\s*(mg|mcg|[uµμ]g|gm?|iu|%)(?![a-z])(.*)$/i;

/**
 * Units per administration from a dose text ("1 tablet" -> 1, "0.5 tab" -> 0.5). Returns null for
 * mass/concentration strings (e.g. "500 mg", "1g") so strength numbers are never multiplied as
 * tablet counts in MAX_DAILY_DOSE checks (AGENTS A1.3).
 */
export function parseUnitsPerAdmin(dose: string | null): number | null {
  if (!dose) return null;
  const s = dose.trim().toLowerCase();
  if (/\b(mg|mcg|ug|g|gm|iu|%)\b/i.test(s)) return null;
  if (STRENGTH.test(s)) return null;
  if (s === 'half' || s.startsWith('half ')) return 0.5;
  const m = /^(\d+(?:\.\d+)?)/.exec(s);
  if (!m?.[1]) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const isPattern = (frequency: string): boolean => frequency.includes('-');

/**
 * How many units each figure of an `n-n-n` pattern stands for, when `units` are written as the dose.
 * `adminsPerDay` sums the figures. "2 tablets, 2-0-2" repeats the dose, and in "1 tablet, 2-0-2" the
 * figures are the tablets: 1. "2 tablets, 1-1-1-1" is two each time, eight a day: 2. Where both
 * readings are possible ("2 tablets, 1-0-2") the higher one counts, so a day's amount over the limit
 * always stops, and one below it is below it either way (T-141).
 */
function unitsPerFigure(units: number | null, pattern: string): number {
  if (units === null || units <= 1) return 1;
  const repeatsTheDose = pattern.split('-').every((n) => Number(n) === 0 || Number(n) === units);
  return repeatsTheDose ? 1 : units;
}

const dosing = (
  units: number | null,
  frequency: string | null,
): Pick<SafetyMed, 'units_per_admin' | 'admins_per_day'> => ({
  units_per_admin: frequency && isPattern(frequency) ? unitsPerFigure(units, frequency) : units,
  admins_per_day: frequency ? adminsPerDay(frequency) : null,
});

/** `(units_per_admin, admins_per_day)` for the max-daily-dose check. */
export function resolveDosing(
  dose: string | null,
  frequency: string | null,
): Pick<SafetyMed, 'units_per_admin' | 'admins_per_day'> {
  return dosing(parseUnitsPerAdmin(dose), frequency);
}

/** "1,000" -> 1000. A comma that does not mark thousands ("1,5") is not guessed. */
function plainNumber(text: string): number | null {
  if (text.includes(',') && !/^\d{1,3}(,\d{2,3})*,\d{3}(\.\d+)?$/.test(text)) return null;
  return Number(text.replaceAll(',', ''));
}

/**
 * A dose written as a strength, in units of the medicine: "500 mg" of a 500 mg tablet -> 1. The mg
 * counted are never more than the mg written, so only a dose that is over the limit can block. A
 * combination is counted as if the mg were those of all its salts together, the lowest reading.
 * `certain` only for one salt, with mg that make whole or half tablets, or whole capsules.
 * null = can't be counted: a strength is not known, or the unit says nothing about the salt.
 */
function unitsFromStrength(
  dose: string,
  med: Pick<SafetyMed, 'salts' | 'form'>,
): { units: number; certain: boolean } | null {
  const [, number = '', unitText = '', rest = ''] = STRENGTH.exec(dose.trim()) ?? [];
  const perUnit = med.salts.reduce((sum, s) => sum + (s.strength_mg ?? NaN), 0);
  // "500mg/5ml" is a concentration, not an amount.
  if (!(perUnit > 0) || /^\s*(\/|per\b)/i.test(rest)) return null;
  const isTablet = /\btablets?\b/i.test(med.form ?? '');
  const isCapsule = /\bcapsules?\b/i.test(med.form ?? '');
  const unit = unitText.toLowerCase();
  let mgPerUnit: number;
  if (unit === 'mg') mgPerUnit = 1;
  else if (/^(mc|[uµμ])g$/.test(unit)) mgPerUnit = 0.001;
  // Grams of a gel or a powder weigh the product, not the salt.
  else if (unit.startsWith('g') && (isTablet || isCapsule)) mgPerUnit = 1000;
  else return null;
  const amount = plainNumber(number);
  if (!amount) return null;
  const units = (amount * mgPerUnit) / perUnit;
  const parts = Math.round(units * (isCapsule ? 1 : 2) * 1e6) / 1e6;
  const isPlainMg = /^\d+(\.\d+)?\s*mg$/i.test(dose.trim());
  const certain =
    med.salts.length === 1 &&
    isPlainMg &&
    (isTablet || isCapsule) &&
    parts > 0 &&
    Number.isInteger(parts);
  return { units, certain };
}

/** True when the text holds one amount: not "1-2 tablets" or "1 tablet (650)". */
const isOneAmount = (dose: string): boolean => !/\d/.test(dose.trim().replace(/^\d+(\.\d+)?/, ''));

const LIQUID = /\b(syrup|suspension|solution|elixir|liquid|drops?|injection|infusion)\b/i;
const SOLID = /\b(tablets?|capsules?)\b/i;

/**
 * True when the dose is written in something else than what the strength is given for: a tablet of a
 * syrup, millilitres of a tablet, a spoon or a drop where the strength is per ml.
 */
function isOtherUnit(dose: string, form: string | null): boolean {
  if (STRENGTH.test(dose.trim())) return false; // judged by unitsFromStrength
  const isMl = /\d\s*(ml|millilit(re|er)s?)\b/i.test(dose);
  if (SOLID.test(form ?? ''))
    return (
      isMl ||
      /\b(spoons?|\w*spoonfuls?|teaspoons?|tablespoons?|tsp|tbsp|drops?|puffs?)\b/i.test(dose)
    );
  return LIQUID.test(form ?? '') && !isMl;
}

/**
 * True when what is written can't be turned into the day's amount with certainty. A dose or
 * frequency that is still empty is not unclear: it is missing, and Approve refuses it.
 */
function isUnclear(
  dose: string | null,
  frequency: string | null,
  units: number | null,
  form: string | null,
): boolean {
  if (frequency && adminsPerDay(frequency) === null) return true;
  if (!dose?.trim()) return false;
  return units === null || !isOneAmount(dose) || isOtherUnit(dose, form);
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
  const strength = unitsFromStrength(dose ?? '', med);
  const written = strength?.units ?? parseUnitsPerAdmin(dose);
  const limits = doseLimits(rules);
  // Without a limit there is nothing to add up to: the dose is already open, or signed as "none".
  const open =
    (strength?.certain === false || isUnclear(dose, frequency, written, med.form)) &&
    med.salts.some((s) => limits.of(s.salt) !== undefined);
  return {
    ...med,
    ...dosing(written, frequency),
    ...(open ? { unchecked: [...new Set([...(med.unchecked ?? []), 'dose' as const])] } : {}),
  };
}
