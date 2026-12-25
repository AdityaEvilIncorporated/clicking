import { describe, expect, it } from 'vitest';
import { checkAllergies, checkDuplicateSalts, runSafetyChecks, uncheckedWhenTyped } from './checks';
import type { SafetyMed, SafetyPatient, SafetyRules, SameMedicine } from './types';

// Made-up substances, groups and limits. Not clinical guidance.
const ADULT: SafetyPatient = { age_years: 40, weight_kg: 60, allergies: [] };
const med = (salt: string, over: Partial<SafetyMed> = {}): SafetyMed => ({
  brand: `Brand of ${salt}`,
  salts: [{ salt, strength_mg: 500 }],
  schedule: 'OTC',
  drug_classes: [],
  form: 'tablet',
  units_per_admin: 1,
  admins_per_day: 2,
  unchecked: [],
  ...over,
});
const same = (strengths_added: boolean): SameMedicine => ({
  main: 'Testicillin',
  strengths_added,
  drug_classes: ['Testicillins'],
});
const rules = (strengths: boolean, over: Partial<SafetyRules> = {}): SafetyRules => ({
  max_daily_mg: { testicillin: 1500 },
  allergy_map: { testword: ['testicillins'] },
  same_medicine: {
    testicillin: same(true),
    ' Testicillin  Trihydrate': same(strengths),
  },
  ...over,
});
const run = (medications: SafetyMed[], r: SafetyRules, allergies: string[] = []) =>
  runSafetyChecks({ patient: { ...ADULT, allergies }, medications, rules: r });

const plain = med('testicillin');
const hydrate = med('testicillin trihydrate');

describe('equal salts (T-128)', () => {
  it('warns about a duplicate across the two names, under the main name', () => {
    expect(checkDuplicateSalts([plain, hydrate], rules(true))).toEqual([
      { code: 'DUPLICATE_SALT', severity: 'warn', indexes: [0, 1], salt: 'testicillin' },
    ]);
    // Twice the same name keeps that name.
    expect(checkDuplicateSalts([hydrate, hydrate], rules(true))[0]?.salt).toBe(
      'testicillin trihydrate',
    );
  });

  it('guesses nothing from the names, and one medicine holding both is no duplicate', () => {
    const { max_daily_mg, allergy_map } = rules(true);
    expect(run([plain, hydrate], { max_daily_mg, allergy_map })).toEqual([
      {
        code: 'NOT_CHECKED',
        severity: 'warn',
        indexes: [0, 1],
        not_checked: ['same_medicine'],
        names: ['testicillin', 'testicillin trihydrate'],
      },
    ]);
    const both = med('', { salts: [...plain.salts, ...hydrate.salts], admins_per_day: 1 });
    expect(checkDuplicateSalts([both], rules(true))).toEqual([]);
  });

  it('an allergy to one name, its group or its word blocks the other', () => {
    for (const [allergy, m] of [
      ['Testicillin', hydrate],
      ['testicillin trihydrate', plain],
      ['testicillins', hydrate],
      ['testword', hydrate],
    ] as const) {
      expect(
        checkAllergies({ ...ADULT, allergies: [allergy] }, [med('other'), m], rules(false)),
      ).toEqual([
        { code: 'ALLERGY', severity: 'block', indexes: [1], allergen: allergy.toLowerCase() },
      ]);
    }
  });

  it('adds the strengths together when that was signed', () => {
    const alerts = run([plain, hydrate], rules(true));
    expect(alerts.map((a) => a.code)).toEqual(['MAX_DAILY_DOSE', 'DUPLICATE_SALT']);
    expect(alerts[0]).toMatchObject({
      indexes: [0, 1],
      salt: 'testicillin',
      total_mg: 2000,
      limit_mg: 1500,
    });
    // The hydrate alone is held to the same limit, under its own name.
    expect(run([{ ...hydrate, admins_per_day: 4 }], rules(true))).toMatchObject([
      { code: 'MAX_DAILY_DOSE', salt: 'testicillin trihydrate', total_mg: 2000 },
    ]);
  });

  it('adds both names up inside one combination, and keeps the stricter of two limits', () => {
    const both = med('', { salts: [...plain.salts, ...hydrate.salts], admins_per_day: 1 });
    const strict = rules(true, {
      max_daily_mg: { testicillin: 1500, 'testicillin trihydrate': 900 },
    });
    expect(run([both], strict)).toMatchObject([
      { code: 'MAX_DAILY_DOSE', salt: 'testicillin', total_mg: 1000, limit_mg: 900 },
    ]);
  });

  it('without that signature it adds nothing up and says the dose is not checked', () => {
    expect(run([plain, med('other'), hydrate], rules(false))).toEqual([
      { code: 'DUPLICATE_SALT', severity: 'warn', indexes: [0, 2], salt: 'testicillin' },
      { code: 'NOT_CHECKED', severity: 'warn', indexes: [0], not_checked: ['dose'] },
      { code: 'NOT_CHECKED', severity: 'warn', indexes: [2], not_checked: ['dose'] },
    ]);
    // Each name is still held to its own limit: the note replaces no block.
    const alerts = run([{ ...plain, admins_per_day: 4 }, hydrate], rules(false));
    expect(alerts.map((a) => a.code)).toEqual([
      'MAX_DAILY_DOSE',
      'DUPLICATE_SALT',
      'NOT_CHECKED',
      'NOT_CHECKED',
    ]);
    expect(run([plain], rules(false))).toEqual([]);
  });

  it('a medicine signed as having no daily limit has no dose to check', () => {
    const alerts = run([plain, hydrate], rules(false, { max_daily_mg: {} }));
    expect(alerts.map((a) => a.code)).toEqual(['DUPLICATE_SALT']);
  });

  it('a typed medicine uses the limit of its main name only when the strengths are equal', () => {
    expect(uncheckedWhenTyped(hydrate.salts, rules(true))).toEqual(['allergy', 'schedule']);
    expect(uncheckedWhenTyped(hydrate.salts, rules(false))).toContain('dose');
  });
});
