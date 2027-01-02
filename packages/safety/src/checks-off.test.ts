import { describe, expect, it } from 'vitest';
import { runSafetyChecks, type CheckOff, type SafetyInput, type SafetyMed } from './index';

const med = (over: Partial<SafetyMed>): SafetyMed => ({
  brand: 'Made-up 500',
  salts: [{ salt: 'paracetamol', strength_mg: 1000 }],
  schedule: 'H1',
  drug_classes: [],
  form: 'tablet',
  units_per_admin: 2,
  admins_per_day: 3,
  ...over,
});
const INPUT: SafetyInput = {
  patient: { age_years: 40, weight_kg: 70, allergies: ['paracetamol'] },
  medications: [med({}), med({ brand: 'Other 500', schedule: 'X' })],
  rules: { max_daily_mg: { paracetamol: 4000 }, allergy_map: {} },
};
const codes = (off?: CheckOff[]) =>
  runSafetyChecks({ ...INPUT, ...(off ? { off } : {}) }).map((a) => a.code);

describe('checks switched off for a clinic (D-067)', () => {
  const ALL = ['ALLERGY', 'MAX_DAILY_DOSE', 'DUPLICATE_SALT', 'SCHEDULE_X', 'SCHEDULE_H1'];

  it('runs every check when nothing is off', () => {
    expect(codes()).toEqual(ALL);
    expect(codes([])).toEqual(ALL);
    expect(codes(['missing_dose'])).toEqual(ALL);
  });

  it.each([
    ['allergy', ['ALLERGY']],
    ['max_dose', ['MAX_DAILY_DOSE']],
    ['duplicate', ['DUPLICATE_SALT']],
    ['schedule', ['SCHEDULE_X', 'SCHEDULE_H1']],
  ] as const)('%s takes away only its own warnings', (off, gone) => {
    expect(codes([off])).toEqual(ALL.filter((code) => !(gone as readonly string[]).includes(code)));
  });

  it('leaves the switched-off checks out of "not checked", and keeps the rest', () => {
    const medications = [med({ salts: [], unchecked: ['allergy', 'dose', 'schedule'] })];
    const run = (off: CheckOff[]) => runSafetyChecks({ ...INPUT, medications, off });
    expect(run(['allergy'])[0]).toMatchObject({ not_checked: ['dose', 'schedule'] });
    expect(run(['allergy', 'max_dose', 'schedule']).map((a) => a.code)).toEqual([]);
  });
});
