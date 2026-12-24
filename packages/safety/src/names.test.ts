import { describe, expect, it } from 'vitest';
import { runSafetyChecks, SAME_SUBSTANCE_NAMES, withOneName, type SafetyMed } from './index';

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
