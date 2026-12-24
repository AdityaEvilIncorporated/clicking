import { describe, expect, it } from 'vitest';
import { runSafetyChecks } from './checks';
import { parseUnitsPerAdmin, resolveDosing, withDosing } from './dosing';
import type { SafetyMed, SafetyRules } from './types';

// Made-up substance and limit. Not clinical guidance.
const RULES: SafetyRules = { max_daily_mg: { testamol: 2000 }, allergy_map: {} };
const MED: SafetyMed = {
  brand: 'Testol 500',
  salts: [{ salt: 'Testamol', strength_mg: 500 }],
  schedule: 'OTC',
  drug_classes: [],
  form: 'oral tablet',
  units_per_admin: null,
  admins_per_day: null,
  unchecked: [],
};
const read = (dose: string | null, frequency: string | null, over: Partial<SafetyMed> = {}) => {
  const m = withDosing({ ...MED, ...over }, dose, frequency, RULES);
  return [m.units_per_admin, m.admins_per_day, m.unchecked?.includes('dose') ?? false];
};
const NOTED = true;
const FINE = false;

describe('parseUnitsPerAdmin and resolveDosing', () => {
  it('reads plain amounts only', () => {
    expect(['1 tablet', '2.5 ml', 'half', 'Half tablet'].map(parseUnitsPerAdmin)).toEqual([
      1, 2.5, 0.5, 0.5,
    ]);
    expect([null, '', '0 tablets', '500 mg', 'as directed'].map(parseUnitsPerAdmin)).toEqual(
      Array(5).fill(null),
    );
  });
  it('a pattern counts its own units', () => {
    expect(resolveDosing('2 tablets', '2-0-2')).toEqual({ units_per_admin: 1, admins_per_day: 4 });
    expect(resolveDosing(null, null)).toEqual({ units_per_admin: null, admins_per_day: null });
  });
});

describe('withDosing (T-128)', () => {
  it.each([
    ['1 tablet', 'BD', 1, 2],
    ['500 mg', 'BD', 1, 2],
    ['500mg', 'TDS', 1, 3],
    ['1000 MG', 'OD', 2, 1],
    ['250 mg', 'BD', 0.5, 2],
    ['750 mg', 'OD', 1.5, 1],
    ['500 mg', '1-0-1', 1, 2],
    ['1000 mg', '2-0-2', 1, 4],
    ['1 tablet', '2-0-2', 1, 4],
    ['0.5 tablet', '0.5-0-0.5', 1, 1],
  ])('adds up %s %s', (dose, frequency, units, admins) => {
    expect(read(dose, frequency)).toEqual([units, admins, FINE]);
  });

  it.each([
    ['as directed', 'BD', null, 2],
    ['125 mg', 'BD', null, 2], // a quarter tablet
    ['600 mg', 'BD', null, 2],
    ['0 mg', 'BD', null, 2],
    ['1 g', 'BD', null, 2],
    ['1,000 mg', 'BD', null, 2],
    ['500 mg tablet', 'BD', null, 2],
    ['1 tablet', 'SOS', 1, null],
    ['as directed', '1-0-1', 1, 2],
    ['1-2 tablets', 'BD', 1, 2], // counted as before, but said so
    ['2 tablets', '1-0-1', 1, 2], // may be four a day
    ['1000 mg', '1-0-1', 1, 2],
    ['1000mg', '1-0-1', 1, 2],
    ['2 tablets', '1-0-2', 1, 3],
  ])('says so when it can not add up %s %s', (dose, frequency, units, admins) => {
    expect(read(dose, frequency)).toEqual([units, admins, NOTED]);
  });

  it('understands mg only for a tablet with one salt of known strength', () => {
    const [salt] = MED.salts;
    if (!salt) throw new Error('no salt');
    for (const over of [
      { form: 'capsule' },
      { form: 'syrup' },
      { form: null },
      { salts: [salt, { salt: 'other', strength_mg: 5 }] },
      { salts: [{ ...salt, strength_mg: null }] },
    ]) {
      expect(read('500 mg', 'BD', over)).toEqual([null, 2, NOTED]);
    }
  });

  it('an empty dose or frequency is missing, not unclear', () => {
    expect(read(null, null)).toEqual([null, null, FINE]);
    expect(read(' ', 'BD')).toEqual([null, 2, FINE]);
    expect(read('1 tablet', null)).toEqual([1, null, FINE]);
    expect(read('as directed', null)).toEqual([null, null, NOTED]);
  });

  it('says nothing when no salt has a limit to add up to', () => {
    expect(read('as directed', 'BD', { salts: [{ salt: 'nolimit', strength_mg: 5 }] })[2]).toBe(
      FINE,
    );
  });

  it('keeps what was open already, also for a medicine that says nothing about it', () => {
    const open = (unchecked?: SafetyMed['unchecked']) => {
      const rest: SafetyMed = { ...MED };
      delete rest.unchecked;
      return withDosing(unchecked ? { ...rest, unchecked } : rest, 'as directed', 'BD', RULES)
        .unchecked;
    };
    expect(open()).toEqual(['dose']);
    expect(open(['allergy', 'dose'])).toEqual(['allergy', 'dose']);
  });

  it('"500 mg" can now block, and the note never replaces a block', () => {
    const alerts = (dose: string, frequency: string) =>
      runSafetyChecks({
        patient: { age_years: 40, weight_kg: 60, allergies: [] },
        medications: [withDosing(MED, dose, frequency, RULES)],
        rules: RULES,
      }).map((a) => [a.code, a.severity]);
    expect(alerts('1000 mg', 'TDS')).toEqual([['MAX_DAILY_DOSE', 'block']]);
    expect(alerts('5-6 tablets', 'OD')).toEqual([
      ['MAX_DAILY_DOSE', 'block'],
      ['NOT_CHECKED', 'warn'],
    ]);
    expect(alerts('as directed', 'OD')).toEqual([['NOT_CHECKED', 'warn']]);
  });
});
