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

describe('a strength is never a number of units (T-131)', () => {
  it.each(
    ['mg', 'mcg', 'µg', 'μg', 'ug', 'g', 'gm', 'IU', '%'].flatMap((unit) =>
      ['', ' '].map((space) => `1.5${space}${unit}`),
    ),
  )('%s', (dose) => {
    expect(parseUnitsPerAdmin(dose)).toBeNull();
    expect(read(dose, 'BD')[2]).toBe(NOTED);
  });

  it('reads volumes and counts as before', () => {
    expect(
      ['500ml', '5 ml', '2 tablets', '10 units', '2 tablets 500mg', '1 glass'].map(
        parseUnitsPerAdmin,
      ),
    ).toEqual([500, 5, 2, 10, 2, 1]);
  });

  // The report's table: a made-up salt with a limit of 4000 mg a day. "Before" is T-128's answer,
  // with the mg it counted. A block that was right stays, now with the right total.
  const TABLET = { form: 'tablet', strengths: [500] };
  const CAPSULE = { form: 'capsule', strengths: [500] };
  const SYRUP = { form: 'syrup', strengths: [50] };
  const COMBINATION = { form: 'tablet', strengths: [500, 125] };
  const GEL = { form: 'gel', strengths: [10] };
  it.each([
    // dose, frequency, medicine, before, after
    ['500mg', 'BD', CAPSULE, 'block 500000', 'nothing'],
    ['500 mg', 'BD', CAPSULE, 'note', 'nothing'],
    ['500mg', '1-0-1', CAPSULE, 'note', 'nothing'],
    ['250mg', 'BD', CAPSULE, 'block 250000', 'note'],
    ['2500mg', 'BD', CAPSULE, 'block 2500000', 'block 5000'],
    ['2500 mg', 'BD', CAPSULE, 'note', 'block 5000'],
    ['500mg', 'BD', SYRUP, 'block 50000', 'note'],
    ['2500mg', 'BD', SYRUP, 'block 250000', 'block 5000 + note'],
    ['2500 mg', 'BD', SYRUP, 'note', 'block 5000 + note'],
    ['500mg/5ml', 'BD', SYRUP, 'block 50000 + note', 'note'],
    ['5%', 'BD', TABLET, 'block 5000', 'note'],
    ['600mg', 'BD', TABLET, 'block 600000', 'note'],
    ['5200mg', 'BD', TABLET, 'block 5200000', 'block 10400 + note'],
    ['5200 mg', 'BD', TABLET, 'note', 'block 10400 + note'],
    ['500mg tablet', 'BD', TABLET, 'block 500000', 'note'],
    ['500-1000mg', 'BD', TABLET, 'block 500000 + note', 'note'],
    ['1g', 'BD', TABLET, 'nothing', 'note'],
    ['1g', '1-0-1', TABLET, 'nothing', 'note'],
    ['3g', 'BD', TABLET, 'nothing', 'block 6000 + note'],
    ['3 g', 'BD', TABLET, 'note', 'block 6000 + note'],
    ['5g', 'BD', TABLET, 'block 5000', 'block 10000 + note'],
    ['5g', 'BD', SYRUP, 'nothing', 'note'],
    ['5g', 'BD', GEL, 'nothing', 'note'],
    ['500mcg', 'BD', TABLET, 'block 500000', 'note'],
    ['60000IU', 'BD', TABLET, 'block 60000000', 'note'],
    ['625mg', 'BD', COMBINATION, 'block 625000', 'note'],
    ['5200mg', 'BD', COMBINATION, 'block 5200000', 'block 8320 + note'],
    ['5200 mg', 'BD', COMBINATION, 'note', 'block 8320 + note'],
  ])('%s %s of %o: %s, now %s', (dose, frequency, { form, strengths }, _before, after) => {
    const rules: SafetyRules = { max_daily_mg: { testamol: 4000 }, allergy_map: {} };
    const salts = strengths.map((strength_mg, i) => ({
      salt: i ? 'other' : 'testamol',
      strength_mg,
    }));
    const answer = runSafetyChecks({
      patient: { age_years: 40, weight_kg: 60, allergies: [] },
      medications: [withDosing({ ...MED, form, salts }, dose, frequency, rules)],
      rules,
    }).map((a) => (a.code === 'MAX_DAILY_DOSE' ? `block ${String(a.total_mg)}` : 'note'));
    expect(answer.join(' + ') || 'nothing').toBe(after);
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
    ['125 mg', 'BD', 0.25, 2], // the mg count (T-131), a quarter tablet is still said
    ['600 mg', 'BD', 1.2, 2],
    ['0 mg', 'BD', null, 2],
    ['1 g', 'BD', 2, 2],
    ['1,000 mg', 'BD', 2, 2],
    ['500 mg tablet', 'BD', 1, 2],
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

  it('is certain about mg only for a tablet or capsule with one salt of known strength', () => {
    const [salt] = MED.salts;
    if (!salt) throw new Error('no salt');
    expect(read('500 mg', 'BD', { form: 'capsule' })).toEqual([1, 2, FINE]);
    expect(read('250 mg', 'BD', { form: 'capsule' })).toEqual([0.5, 2, NOTED]); // no half capsules
    for (const form of ['syrup', null]) {
      expect(read('500 mg', 'BD', { form })).toEqual([1, 2, NOTED]);
    }
    // 625 mg of a 500 + 125 combination: one tablet if both salts are meant, never fewer.
    const combination = [salt, { salt: 'other', strength_mg: 125 }];
    expect(read('625 mg', 'BD', { salts: combination })).toEqual([1, 2, NOTED]);
    expect(read('500 mg', 'BD', { salts: [{ ...salt, strength_mg: null }] })).toEqual([
      null,
      2,
      NOTED,
    ]);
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
