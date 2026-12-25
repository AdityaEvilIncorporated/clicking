import { describe, expect, it } from 'vitest';
import {
  needsOverrideReason,
  runSafetyChecks,
  SAME_SUBSTANCE_NAMES,
  withOneName,
  type SafetyMed,
} from './index';

const med = (brand: string, salt: string): SafetyMed => ({
  brand,
  salts: [{ salt, strength_mg: 500 }],
  schedule: 'OTC',
  drug_classes: [],
  form: 'tablet',
  units_per_admin: 2,
  admins_per_day: 3,
});
const check = (allergies: string[], medications: SafetyMed[], max_daily_mg = {}) =>
  runSafetyChecks({
    patient: { age_years: 30, weight_kg: 60, allergies },
    medications,
    rules: { max_daily_mg, allergy_map: {} },
  }).map((a) => a.code);

describe('one name for a substance with two official names (T-057)', () => {
  it('an allergy under either name blocks the medicine under the other', () => {
    expect(check(['Paracetamol'], [med('A', 'acetaminophen')])).toEqual(['ALLERGY']);
    expect(check(['acetaminophen'], [med('A', 'paracetamol')])).toEqual(['ALLERGY']);
    expect(check(['Amoxycillin'], [med('A', 'amoxicillin')])).toEqual(['ALLERGY']);
  });

  it('finds the duplicate, and adds the daily dose, across the two names', () => {
    const both = [med('A', 'acetaminophen'), med('B', 'paracetamol')];
    expect(check([], both)).toEqual(['DUPLICATE_SALT']);
    expect(check([], both, { paracetamol: 4000 })).toEqual(['MAX_DAILY_DOSE', 'DUPLICATE_SALT']);
  });

  it('changes whole words only, and never joins a salt or a relative to a substance', () => {
    expect(withOneName('Albuterol sulfate and levalbuterol')).toBe(
      'Salbutamol sulfate and levosalbutamol',
    );
    expect(withOneName('methscopolamine')).toBe('methscopolamine');
    expect(check(['salbutamol'], [med('A', 'albuterol sulfate')])).toEqual([]);
    expect(check(['salbutamol'], [med('A', 'levalbuterol')])).toEqual([]);
  });

  it('never leads from one replaced name to another', () => {
    for (const name of Object.values(SAME_SUBSTANCE_NAMES)) expect(withOneName(name)).toBe(name);
  });
});

describe('two names that may be one medicine (T-140)', () => {
  const note = (a: string, b: string, same_medicine = {}) =>
    runSafetyChecks({
      patient: { age_years: 30, weight_kg: 60, allergies: [] },
      medications: [med('A', a), med('B', b)],
      rules: { max_daily_mg: {}, allergy_map: {}, same_medicine },
    });

  it('gives a note that never blocks, and calls nothing a duplicate', () => {
    const alerts = note('amlodipine', 'Amlodipine Besylate');
    expect(alerts).toEqual([
      {
        code: 'NOT_CHECKED',
        severity: 'warn',
        indexes: [0, 1],
        not_checked: ['same_medicine'],
        names: ['amlodipine', 'amlodipine besylate'],
      },
    ]);
    expect(alerts.some(needsOverrideReason)).toBe(false);
  });

  it.each([
    ['amoxicillin sodium', 'amoxicillin trihydrate', true],
    ['acetaminophen', 'paracetamol hydrochloride', true],
    ['calcium carbonate', 'calcium citrate', true],
    ['zinc sulfate', 'zinc gluconate', true],
    ['metformin hydrochloride', 'cetirizine hydrochloride', false],
    ['atorvastatin calcium', 'calcium carbonate', false],
    ['folic acid', 'ascorbic acid', false],
    ['vitamin b12', 'vitamin d3', false],
    ['cetirizine', 'levocetirizine', false],
  ])('%s and %s: %s', (a, b, expected) => {
    expect(note(a, b).length > 0).toBe(expected);
  });

  it('stops once a pharmacist has said what the names are', () => {
    const signed = (main: string) => ({ main, strengths_added: true, drug_classes: [] });
    const equal = { amlodipine: signed('amlodipine'), 'amlodipine besylate': signed('amlodipine') };
    expect(note('amlodipine', 'amlodipine besylate', equal).map((a) => a.code)).toEqual([
      'DUPLICATE_SALT',
    ]);
    const apart = { 'insulin one': signed('insulin one'), 'insulin two': signed('insulin two') };
    expect(note('insulin one', 'insulin two', apart)).toEqual([]);
    expect(note('insulin one', 'insulin two')).toHaveLength(1);
  });

  it('says nothing about names inside one medicine', () => {
    const one = {
      ...med('A', 'x'),
      salts: [
        { salt: 'zinc oxide', strength_mg: 1 },
        { salt: 'zinc sulfate', strength_mg: 1 },
      ],
    };
    expect(check([], [one])).toEqual([]);
  });
});
