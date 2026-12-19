// LOCKED acceptance tests for T-008 (written by HQ). Workers must not edit this file (AGENTS B §5.3).
// If a test is wrong, write .collab/msgs/to-claude/ and stop that part.
// T-008 makes these run by adding `tests/locked/**/*.test.ts` to the root Vitest include.
// Synthetic data only. Doses and limits below are test fixtures, not clinical guidance.
import { describe, expect, it } from 'vitest';
import { runSafetyChecks, type SafetyInput, type SafetyMed } from '@clinic-os/safety';

const RULES: SafetyInput['rules'] = {
  // mg per day, adult. Fixture values for tests only.
  max_daily_mg: { paracetamol: 4000, ibuprofen: 2400, metformin: 2550 },
  // allergen → drug classes or salts it covers
  allergy_map: {
    penicillin: ['penicillins'],
    nsaids: ['nsaids'],
    sulfa: ['sulfonamides'],
  },
};

const adult: SafetyInput['patient'] = { age_years: 34, weight_kg: 70, allergies: [] };

function med(p: Partial<SafetyMed> & Pick<SafetyMed, 'brand' | 'salts'>): SafetyMed {
  return {
    schedule: 'H',
    drug_classes: [],
    form: 'tablet',
    units_per_admin: 1,
    admins_per_day: 1,
    ...p,
  };
}

const DOLO_650 = {
  brand: 'Dolo 650',
  salts: [{ salt: 'paracetamol', strength_mg: 650 }],
  schedule: 'OTC' as const,
  drug_classes: ['analgesics'],
};
const COMBIFLAM = {
  brand: 'Combiflam',
  salts: [
    { salt: 'ibuprofen', strength_mg: 400 },
    { salt: 'paracetamol', strength_mg: 325 },
  ],
  drug_classes: ['nsaids', 'analgesics'],
};
const AUGMENTIN_625 = {
  brand: 'Augmentin 625 Duo',
  salts: [
    { salt: 'amoxicillin', strength_mg: 500 },
    { salt: 'clavulanic acid', strength_mg: 125 },
  ],
  drug_classes: ['penicillins'],
};

const codes = (input: SafetyInput) =>
  runSafetyChecks(input)
    .map((a) => a.code)
    .sort();

describe('allergy (blocking)', () => {
  it('blocks a penicillin-class drug for a penicillin-allergic patient', () => {
    const alerts = runSafetyChecks({
      patient: { ...adult, allergies: ['Penicillin'] },
      medications: [med(DOLO_650), med(AUGMENTIN_625)],
      rules: RULES,
    });
    const allergy = alerts.filter((a) => a.code === 'ALLERGY');
    expect(allergy).toHaveLength(1);
    expect(allergy[0]?.severity).toBe('block');
    expect(allergy[0]?.indexes).toEqual([1]);
  });

  it('matches an allergy recorded as a salt name, ignoring case and spaces', () => {
    const alerts = runSafetyChecks({
      patient: { ...adult, allergies: ['  AMOXICILLIN '] },
      medications: [med(AUGMENTIN_625)],
      rules: RULES,
    });
    expect(alerts.some((a) => a.code === 'ALLERGY' && a.severity === 'block')).toBe(true);
  });

  it('raises nothing when the patient has no matching allergy', () => {
    expect(
      codes({
        patient: { ...adult, allergies: ['sulfa'] },
        medications: [med(AUGMENTIN_625)],
        rules: RULES,
      }),
    ).not.toContain('ALLERGY');
  });
});

describe('duplicate salt across brands (FDCs)', () => {
  it('flags paracetamol in Dolo 650 and Combiflam together', () => {
    const dup = runSafetyChecks({
      patient: adult,
      medications: [med(DOLO_650), med(COMBIFLAM)],
      rules: RULES,
    }).filter((a) => a.code === 'DUPLICATE_SALT');
    expect(dup).toHaveLength(1);
    expect(dup[0]?.severity).toBe('warn');
    expect(dup[0]?.indexes).toEqual([0, 1]);
    expect(dup[0]?.salt).toBe('paracetamol');
  });

  it('does not flag different salts', () => {
    expect(
      codes({ patient: adult, medications: [med(DOLO_650), med(AUGMENTIN_625)], rules: RULES }),
    ).not.toContain('DUPLICATE_SALT');
  });
});

describe('Schedule H1 / X', () => {
  it('tags H1 and X; H and OTC raise nothing', () => {
    const alerts = runSafetyChecks({
      patient: adult,
      medications: [
        med({
          brand: 'Testbrand H1',
          salts: [{ salt: 'cefixime', strength_mg: 200 }],
          schedule: 'H1',
        }),
        med({
          brand: 'Testbrand X',
          salts: [{ salt: 'testazepam', strength_mg: 1 }],
          schedule: 'X',
        }),
        med({
          brand: 'Testbrand H',
          salts: [{ salt: 'amlodipine', strength_mg: 5 }],
          schedule: 'H',
        }),
        med(DOLO_650),
      ],
      rules: RULES,
    });
    expect(alerts.find((a) => a.code === 'SCHEDULE_H1')?.indexes).toEqual([0]);
    expect(alerts.find((a) => a.code === 'SCHEDULE_X')?.indexes).toEqual([1]);
    expect(alerts.filter((a) => a.code.startsWith('SCHEDULE_'))).toHaveLength(2);
  });
});

describe('max daily dose (blocking), summed across brands', () => {
  it('passes 1 tablet of Dolo 650 four times a day (2600 mg)', () => {
    expect(
      codes({
        patient: adult,
        medications: [med({ ...DOLO_650, admins_per_day: 4 })],
        rules: RULES,
      }),
    ).not.toContain('MAX_DAILY_DOSE');
  });

  it('blocks 2 tablets of Dolo 650 four times a day (5200 mg)', () => {
    const max = runSafetyChecks({
      patient: adult,
      medications: [med({ ...DOLO_650, units_per_admin: 2, admins_per_day: 4 })],
      rules: RULES,
    }).filter((a) => a.code === 'MAX_DAILY_DOSE');
    expect(max).toHaveLength(1);
    expect(max[0]?.severity).toBe('block');
    expect(max[0]?.salt).toBe('paracetamol');
  });

  it('sums paracetamol from two brands: 3900 + 975 = 4875 mg blocks and names both rows', () => {
    const max = runSafetyChecks({
      patient: adult,
      medications: [
        med({ ...DOLO_650, units_per_admin: 2, admins_per_day: 3 }),
        med({ ...COMBIFLAM, admins_per_day: 3 }),
      ],
      rules: RULES,
    }).filter((a) => a.code === 'MAX_DAILY_DOSE');
    expect(max).toHaveLength(1);
    expect(max[0]?.indexes).toEqual([0, 1]);
  });

  it('makes no max-dose claim when units or frequency are unknown', () => {
    expect(
      codes({
        patient: adult,
        medications: [med({ ...DOLO_650, units_per_admin: null })],
        rules: RULES,
      }),
    ).not.toContain('MAX_DAILY_DOSE');
  });

  it('ignores salts with no limit in the table', () => {
    expect(
      codes({
        patient: adult,
        medications: [
          med({
            brand: 'Testbrand',
            salts: [{ salt: 'amlodipine', strength_mg: 500 }],
            admins_per_day: 10,
          }),
        ],
        rules: RULES,
      }),
    ).not.toContain('MAX_DAILY_DOSE');
  });
});

describe('paediatric weight', () => {
  it('warns when a child under 12 gets a syrup or drops and weight is missing', () => {
    const alerts = runSafetyChecks({
      patient: { age_years: 8, weight_kg: null, allergies: [] },
      medications: [med({ ...DOLO_650, form: 'syrup' })],
      rules: RULES,
    });
    expect(alerts.find((a) => a.code === 'PEDIATRIC_WEIGHT_MISSING')?.severity).toBe('warn');
  });

  it('stays silent when weight is recorded', () => {
    expect(
      codes({
        patient: { age_years: 8, weight_kg: 24, allergies: [] },
        medications: [med({ ...DOLO_650, form: 'syrup' })],
        rules: RULES,
      }),
    ).not.toContain('PEDIATRIC_WEIGHT_MISSING');
  });
});

describe('determinism', () => {
  it('returns identical output for identical input and never mutates the input', () => {
    const input: SafetyInput = {
      patient: { ...adult, allergies: ['nsaids'] },
      medications: [med(DOLO_650), med({ ...COMBIFLAM, units_per_admin: 4, admins_per_day: 4 })],
      rules: RULES,
    };
    const snapshot = structuredClone(input);
    const a = runSafetyChecks(input);
    const b = runSafetyChecks(structuredClone(input));
    expect(a).toEqual(b);
    expect(input).toEqual(snapshot);
  });

  it('a clean prescription produces no alerts (silence = verified)', () => {
    expect(runSafetyChecks({ patient: adult, medications: [med(DOLO_650)], rules: RULES })).toEqual(
      [],
    );
  });
});
