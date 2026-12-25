// Table-driven tests for the deterministic safety checks (T-008). Synthetic data only: doses and
// limits here are test fixtures, NOT clinical guidance.
import { describe, expect, it } from 'vitest';
import {
  adminsPerDay,
  checkAllergies,
  checkDuplicateSalts,
  checkMaxDailyDose,
  checkPediatricWeight,
  checkSchedules,
  checkUnchecked,
  hasBlockingAlert,
  isPediatricLiquid,
  isSosFrequency,
  needsOverrideReason,
  normalizeTerm,
  runSafetyChecks,
  SEVERITY,
  sosAdminsPerDay,
  type SafetyAlert,
  type SafetyMed,
  type SafetyPatient,
  type SafetyRules,
  uncheckedWhenTyped,
} from './index';

const RULES: SafetyRules = {
  max_daily_mg: { paracetamol: 4000, ibuprofen: 2400, ' Metformin ': 2550 },
  allergy_map: { penicillin: ['penicillins'], NSAIDs: ['nsaids', 'aspirin'] },
};
const ADULT: SafetyPatient = { age_years: 34, weight_kg: 70, allergies: [] };

function med(p: Partial<SafetyMed> = {}): SafetyMed {
  return {
    brand: 'Testbrand',
    salts: [{ salt: 'testamol', strength_mg: 100 }],
    schedule: 'H',
    drug_classes: [],
    form: 'tablet',
    units_per_admin: 1,
    admins_per_day: 1,
    ...p,
  };
}
const para = (mg: number, p: Partial<SafetyMed> = {}): SafetyMed =>
  med({ brand: `Para ${mg}`, salts: [{ salt: 'paracetamol', strength_mg: mg }], ...p });

describe('normalizeTerm', () => {
  it.each([
    ['  Clavulanic   Acid ', 'clavulanic acid'],
    ['PARACETAMOL', 'paracetamol'],
    ['\tibuprofen\n', 'ibuprofen'],
    ['', ''],
  ])('%j → %j', (input, out) => expect(normalizeTerm(input)).toBe(out));
});

describe('checkAllergies', () => {
  const cases: {
    name: string;
    allergies: string[];
    meds: SafetyMed[];
    rules?: SafetyRules;
    want: { allergen: string; indexes: number[] }[];
  }[] = [
    {
      name: 'class via allergy map',
      allergies: ['Penicillin'],
      meds: [med(), med({ drug_classes: ['Penicillins'] })],
      want: [{ allergen: 'penicillin', indexes: [1] }],
    },
    {
      name: 'map key matched case-insensitively, covers a salt',
      allergies: ['nsaids'],
      meds: [med({ salts: [{ salt: 'Aspirin', strength_mg: 75 }] })],
      want: [{ allergen: 'nsaids', indexes: [0] }],
    },
    {
      name: 'allergy written as the salt itself (not in the map)',
      allergies: [' amoxicillin '],
      meds: [med({ salts: [{ salt: 'Amoxicillin', strength_mg: 500 }] })],
      want: [{ allergen: 'amoxicillin', indexes: [0] }],
    },
    {
      name: 'allergy written as a brand name',
      allergies: ['testbrand'],
      meds: [med()],
      want: [{ allergen: 'testbrand', indexes: [0] }],
    },
    {
      name: 'allergy written as a class name with no map entry',
      allergies: ['sulfonamides'],
      meds: [med({ drug_classes: ['sulfonamides'] })],
      rules: { max_daily_mg: {}, allergy_map: {} },
      want: [{ allergen: 'sulfonamides', indexes: [0] }],
    },
    {
      name: 'duplicate and blank allergies collapse',
      allergies: ['Penicillin', 'penicillin ', '   '],
      meds: [med({ drug_classes: ['penicillins'] }), med({ drug_classes: ['penicillins'] })],
      want: [{ allergen: 'penicillin', indexes: [0, 1] }],
    },
    {
      name: 'two allergens, two alerts',
      allergies: ['penicillin', 'nsaids'],
      meds: [med({ drug_classes: ['nsaids'] }), med({ drug_classes: ['penicillins'] })],
      want: [
        { allergen: 'penicillin', indexes: [1] },
        { allergen: 'nsaids', indexes: [0] },
      ],
    },
    { name: 'no allergies', allergies: [], meds: [med()], want: [] },
    {
      name: 'no match',
      allergies: ['sulfa'],
      meds: [med({ drug_classes: ['penicillins'] })],
      want: [],
    },
    {
      name: 'map entries for one allergen spelled twice are merged',
      allergies: ['latex'],
      meds: [med({ drug_classes: ['b'] })],
      rules: { max_daily_mg: {}, allergy_map: { latex: ['a'], ' LATEX ': ['b'] } },
      want: [{ allergen: 'latex', indexes: [0] }],
    },
  ];
  it.each(cases)('$name', ({ allergies, meds, rules, want }) => {
    const got = checkAllergies({ ...ADULT, allergies }, meds, rules ?? RULES);
    expect(got).toEqual(
      want.map((w) => ({
        code: 'ALLERGY',
        severity: 'block',
        indexes: w.indexes,
        allergen: w.allergen,
      })),
    );
  });
});

describe('checkDuplicateSalts', () => {
  const cases: { name: string; meds: SafetyMed[]; want: { salt: string; indexes: number[] }[] }[] =
    [
      { name: 'single medicine', meds: [para(650)], want: [] },
      {
        name: 'same salt in two brands',
        meds: [para(650), med(), para(325)],
        want: [{ salt: 'paracetamol', indexes: [0, 2] }],
      },
      {
        name: 'salt names differ only in case and spacing',
        meds: [
          med({ salts: [{ salt: 'Clavulanic  Acid', strength_mg: 125 }] }),
          med({ salts: [{ salt: 'clavulanic acid', strength_mg: 125 }] }),
        ],
        want: [{ salt: 'clavulanic acid', indexes: [0, 1] }],
      },
      {
        name: 'one brand listing a salt twice is not a duplicate',
        meds: [
          med({
            salts: [
              { salt: 'paracetamol', strength_mg: 325 },
              { salt: 'Paracetamol', strength_mg: 325 },
            ],
          }),
        ],
        want: [],
      },
      {
        name: 'blank salt names are ignored',
        meds: [
          med({ salts: [{ salt: ' ', strength_mg: 1 }] }),
          med({ salts: [{ salt: '', strength_mg: 1 }] }),
        ],
        want: [],
      },
      {
        name: 'two duplicated salts across three FDCs',
        meds: [
          med({
            salts: [
              { salt: 'a', strength_mg: 1 },
              { salt: 'b', strength_mg: 1 },
            ],
          }),
          med({
            salts: [
              { salt: 'b', strength_mg: 1 },
              { salt: 'c', strength_mg: 1 },
            ],
          }),
          med({ salts: [{ salt: 'a', strength_mg: 1 }] }),
        ],
        want: [
          { salt: 'a', indexes: [0, 2] },
          { salt: 'b', indexes: [0, 1] },
        ],
      },
    ];
  it.each(cases)('$name', ({ meds, want }) => {
    expect(checkDuplicateSalts(meds)).toEqual(
      want.map((w) => ({
        code: 'DUPLICATE_SALT',
        severity: 'warn',
        indexes: w.indexes,
        salt: w.salt,
      })),
    );
  });
});

describe('checkMaxDailyDose', () => {
  const cases: {
    name: string;
    meds: SafetyMed[];
    rules?: SafetyRules;
    want: { salt: string; indexes: number[]; total: number; limit: number }[];
  }[] = [
    { name: 'exactly at the limit passes', meds: [para(1000, { admins_per_day: 4 })], want: [] },
    {
      name: 'just over the limit blocks',
      meds: [para(1000, { admins_per_day: 4 }), para(1, { units_per_admin: 1 })],
      want: [{ salt: 'paracetamol', indexes: [0, 1], total: 4001, limit: 4000 }],
    },
    {
      name: 'units × admins × strength',
      meds: [para(650, { units_per_admin: 2, admins_per_day: 4 })],
      want: [{ salt: 'paracetamol', indexes: [0], total: 5200, limit: 4000 }],
    },
    {
      name: 'fractional units (half tablets) sum without float noise',
      meds: [para(0.1, { units_per_admin: 0.5, admins_per_day: 3 })],
      rules: { max_daily_mg: { paracetamol: 0.15 }, allergy_map: {} },
      want: [],
    },
    {
      name: 'an unknown row adds nothing but known rows still count',
      meds: [
        para(1000, { units_per_admin: 2, admins_per_day: 3 }),
        para(1000, { units_per_admin: null }),
        para(1000, { admins_per_day: null }),
      ],
      want: [{ salt: 'paracetamol', indexes: [0], total: 6000, limit: 4000 }],
    },
    { name: 'unknown strength makes no claim', meds: [para(0, { admins_per_day: 99 })], want: [] },
    {
      name: 'null strength makes no claim',
      meds: [med({ salts: [{ salt: 'paracetamol', strength_mg: null }], admins_per_day: 99 })],
      want: [],
    },
    {
      name: 'zero or negative frequency makes no claim',
      meds: [para(5000, { admins_per_day: 0 })],
      want: [],
    },
    {
      name: 'NaN units makes no claim',
      meds: [para(5000, { units_per_admin: Number.NaN })],
      want: [],
    },
    {
      name: 'rules key spelled with spaces/case still applies',
      meds: [med({ salts: [{ salt: 'metformin', strength_mg: 1000 }], admins_per_day: 3 })],
      want: [{ salt: 'metformin', indexes: [0], total: 3000, limit: 2550 }],
    },
    {
      name: 'stricter limit wins when a salt is listed twice; invalid limits are ignored',
      meds: [para(500, { admins_per_day: 4 })],
      rules: {
        max_daily_mg: { paracetamol: 4000, PARACETAMOL: 1500, ibuprofen: 0 },
        allergy_map: {},
      },
      want: [{ salt: 'paracetamol', indexes: [0], total: 2000, limit: 1500 }],
    },
    {
      name: 'a salt listed twice in one brand is summed once per row',
      meds: [
        med({
          salts: [
            { salt: 'ibuprofen', strength_mg: 400 },
            { salt: 'ibuprofen', strength_mg: 400 },
          ],
          admins_per_day: 4,
        }),
      ],
      want: [{ salt: 'ibuprofen', indexes: [0], total: 3200, limit: 2400 }],
    },
    {
      name: 'two salts over the limit give two alerts',
      meds: [
        med({
          salts: [
            { salt: 'ibuprofen', strength_mg: 900 },
            { salt: 'paracetamol', strength_mg: 1500 },
          ],
          admins_per_day: 3,
        }),
      ],
      want: [
        { salt: 'ibuprofen', indexes: [0], total: 2700, limit: 2400 },
        { salt: 'paracetamol', indexes: [0], total: 4500, limit: 4000 },
      ],
    },
    {
      name: 'no limit for the salt',
      meds: [med({ salts: [{ salt: 'amlodipine', strength_mg: 500 }], admins_per_day: 10 })],
      want: [],
    },
  ];
  it.each(cases)('$name', ({ meds, rules, want }) => {
    expect(checkMaxDailyDose(meds, rules ?? RULES)).toEqual(
      want.map((w) => ({
        code: 'MAX_DAILY_DOSE',
        severity: 'block',
        indexes: w.indexes,
        salt: w.salt,
        total_mg: w.total,
        limit_mg: w.limit,
      })),
    );
  });
});

describe('isPediatricLiquid', () => {
  it.each([
    ['syrup', true],
    ['Dry Syrup', true],
    ['oral suspension', true],
    ['elixir', true],
    ['drops', true],
    ['Oral Drops', true],
    ['drop', true],
    ['eye drops', false],
    ['ear drops', false],
    ['nasal drops', false],
    ['ophthalmic drops', false],
    ['tablet', false],
    ['syrupy tablet', false],
    [null, false],
  ] as const)('%j → %s', (form, want) => expect(isPediatricLiquid(form)).toBe(want));
});

describe('checkPediatricWeight', () => {
  const syrup = med({ form: 'syrup' });
  const cases: {
    name: string;
    patient: Partial<SafetyPatient>;
    meds: SafetyMed[];
    want: number[] | null;
  }[] = [
    {
      name: 'child, syrup, no weight',
      patient: { age_years: 8, weight_kg: null },
      meds: [med(), syrup],
      want: [1],
    },
    { name: 'infant age 0', patient: { age_years: 0, weight_kg: null }, meds: [syrup], want: [0] },
    {
      name: 'weight 0 counts as missing',
      patient: { age_years: 3, weight_kg: 0 },
      meds: [syrup],
      want: [0],
    },
    {
      name: 'weight recorded',
      patient: { age_years: 8, weight_kg: 24 },
      meds: [syrup],
      want: null,
    },
    {
      name: 'age 12 is not a child here',
      patient: { age_years: 12, weight_kg: null },
      meds: [syrup],
      want: null,
    },
    {
      name: 'age unknown makes no claim',
      patient: { age_years: null, weight_kg: null },
      meds: [syrup],
      want: null,
    },
    {
      name: 'negative age is invalid',
      patient: { age_years: -1, weight_kg: null },
      meds: [syrup],
      want: null,
    },
    { name: 'tablets only', patient: { age_years: 8, weight_kg: null }, meds: [med()], want: null },
  ];
  it.each(cases)('$name', ({ patient, meds, want }) => {
    expect(checkPediatricWeight({ ...ADULT, ...patient }, meds)).toEqual(
      want === null ? [] : [{ code: 'PEDIATRIC_WEIGHT_MISSING', severity: 'warn', indexes: want }],
    );
  });
});

describe('checkSchedules', () => {
  it.each([
    { name: 'none', schedules: ['OTC', 'H'] as const, want: [] },
    {
      name: 'X before H1, each listing its rows',
      schedules: ['H1', 'X', 'H', 'H1'] as const,
      want: [
        { code: 'SCHEDULE_X', severity: 'info', indexes: [1] },
        { code: 'SCHEDULE_H1', severity: 'info', indexes: [0, 3] },
      ],
    },
  ])('$name', ({ schedules, want }) => {
    expect(checkSchedules(schedules.map((schedule) => med({ schedule })))).toEqual(want);
  });
});

describe('adminsPerDay', () => {
  it.each([
    ['OD', 1],
    ['bd', 2],
    [' TDS ', 3],
    ['QID', 4],
    ['HS', 1],
    ['STAT', 1],
    ['SOS', null],
    ['Q4H', 6],
    ['Q6H', 4],
    ['Q8H', 3],
    ['Q12H', 2],
    ['ALT_DAY', 1],
    ['WEEKLY', 1],
    ['MONTHLY', 1],
    ['1-0-1', 2],
    ['1-1-1-1', 4],
    ['0.5-0-0.5', 1],
    ['0-0-0', null],
    ['twice daily', null],
    ['toString', null],
    [null, null],
  ] as const)('%j → %j', (f, want) => expect(adminsPerDay(f)).toBe(want));
});

describe('runSafetyChecks', () => {
  it('orders alerts block → warn → info, then by code, row and salt', () => {
    const alerts = runSafetyChecks({
      patient: { age_years: 6, weight_kg: null, allergies: ['penicillin'] },
      medications: [
        med({ brand: 'H1 syrup', schedule: 'H1', form: 'syrup' }),
        para(650, { schedule: 'X', units_per_admin: 4, admins_per_day: 4 }),
        med({
          brand: 'FDC',
          drug_classes: ['penicillins'],
          salts: [
            { salt: 'paracetamol', strength_mg: 325 },
            { salt: 'ibuprofen', strength_mg: 1000 },
            { salt: 'testamol', strength_mg: 1 },
          ],
          admins_per_day: 3,
        }),
      ],
      rules: RULES,
    });
    expect(
      alerts.map((a) => [a.code, a.severity, a.indexes, a.salt ?? a.allergen ?? null]),
    ).toEqual([
      ['ALLERGY', 'block', [2], 'penicillin'],
      ['MAX_DAILY_DOSE', 'block', [1, 2], 'paracetamol'],
      ['MAX_DAILY_DOSE', 'block', [2], 'ibuprofen'],
      ['DUPLICATE_SALT', 'warn', [0, 2], 'testamol'],
      ['DUPLICATE_SALT', 'warn', [1, 2], 'paracetamol'],
      ['PEDIATRIC_WEIGHT_MISSING', 'warn', [0], null],
      ['SCHEDULE_X', 'info', [1], null],
      ['SCHEDULE_H1', 'info', [0], null],
    ]);
    expect(hasBlockingAlert(alerts)).toBe(true);
  });

  it('breaks ties on the same first row by salt name', () => {
    const alerts = runSafetyChecks({
      patient: ADULT,
      medications: [
        med({
          salts: [
            { salt: 'zeta', strength_mg: 1 },
            { salt: 'alpha', strength_mg: 1 },
          ],
        }),
        med({
          salts: [
            { salt: 'zeta', strength_mg: 1 },
            { salt: 'alpha', strength_mg: 1 },
          ],
        }),
      ],
      rules: RULES,
    });
    expect(alerts.map((a) => a.salt)).toEqual(['alpha', 'zeta']);
  });

  it('an empty prescription is silent and does not block', () => {
    const alerts: SafetyAlert[] = runSafetyChecks({
      patient: ADULT,
      medications: [],
      rules: RULES,
    });
    expect(alerts).toEqual([]);
    expect(hasBlockingAlert(alerts)).toBe(false);
  });

  it('is pure: frozen input, repeated runs, identical output', () => {
    const input = Object.freeze({
      patient: Object.freeze({ ...ADULT, allergies: Object.freeze(['nsaids']) }),
      medications: Object.freeze([para(650), para(650, { units_per_admin: 4, admins_per_day: 4 })]),
      rules: RULES,
    });
    const first = runSafetyChecks(input);
    for (let i = 0; i < 5; i++) expect(runSafetyChecks(input)).toEqual(first);
  });
});

describe('SOS / PRN frequency and max-dose ceiling rules (T-042)', () => {
  it.each([
    ['SOS', true],
    ['sos', true],
    [' PRN ', true],
    ['OD', false],
    ['BD', false],
    ['1-0-1', false],
    [null, false],
  ] as const)('isSosFrequency(%j) → %s', (f, want) => {
    expect(isSosFrequency(f)).toBe(want);
  });

  it.each([
    ['SOS', undefined, null],
    ['SOS', null, null],
    ['SOS', 0, null],
    ['SOS', -2, null],
    ['SOS', Number.NaN, null],
    ['SOS', 4, 4],
    ['PRN', 3, 3],
    ['BD', 4, 2],
    ['1-0-1', null, 2],
    [null, 4, null],
  ] as const)('sosAdminsPerDay(%j, %j) → %j', (f, max, want) => {
    expect(sosAdminsPerDay(f, max)).toBe(want);
  });

  it('never invents an unspoken frequency for SOS when no ceiling is provided', () => {
    expect(
      checkMaxDailyDose(
        [para(650, { is_sos: true, units_per_admin: 1, admins_per_day: null })],
        RULES,
      ),
    ).toEqual([]);
    expect(
      checkMaxDailyDose(
        [
          para(650, {
            is_sos: true,
            units_per_admin: 2,
            admins_per_day: null,
            max_admins_per_day: null,
          }),
        ],
        RULES,
      ),
    ).toEqual([]);
  });

  it('uses explicit row max_admins_per_day for SOS and flags overdose with includes_sos', () => {
    const alerts = checkMaxDailyDose(
      [
        para(650, {
          is_sos: true,
          units_per_admin: 2,
          admins_per_day: null,
          max_admins_per_day: 4,
        }),
      ],
      RULES,
    );
    expect(alerts).toEqual([
      {
        code: 'MAX_DAILY_DOSE',
        severity: 'block',
        indexes: [0],
        salt: 'paracetamol',
        total_mg: 5200,
        limit_mg: 4000,
        includes_sos: true,
      },
    ]);
  });

  it('passes SOS within explicit ceiling and sums scheduled + SOS worst-day doses', () => {
    expect(
      checkMaxDailyDose(
        [
          para(650, {
            is_sos: true,
            units_per_admin: 1,
            admins_per_day: null,
            max_admins_per_day: 4,
          }),
        ],
        RULES,
      ),
    ).toEqual([]);

    expect(
      checkMaxDailyDose(
        [
          para(650, { units_per_admin: 1, admins_per_day: 4 }),
          para(650, {
            is_sos: true,
            units_per_admin: 1,
            admins_per_day: null,
            max_admins_per_day: 3,
          }),
        ],
        RULES,
      ),
    ).toEqual([
      {
        code: 'MAX_DAILY_DOSE',
        severity: 'block',
        indexes: [0, 1],
        salt: 'paracetamol',
        total_mg: 4550,
        limit_mg: 4000,
        includes_sos: true,
      },
    ]);
  });

  it('uses the larger of admins_per_day and max_admins_per_day on an SOS row', () => {
    expect(
      checkMaxDailyDose(
        [
          para(1000, {
            is_sos: true,
            units_per_admin: 1,
            admins_per_day: 2,
            max_admins_per_day: 5,
          }),
        ],
        RULES,
      ),
    ).toEqual([
      {
        code: 'MAX_DAILY_DOSE',
        severity: 'block',
        indexes: [0],
        salt: 'paracetamol',
        total_mg: 5000,
        limit_mg: 4000,
        includes_sos: true,
      },
    ]);
  });

  it('ignores max_admins_per_day when is_sos is not true', () => {
    expect(
      checkMaxDailyDose(
        [para(1000, { units_per_admin: 1, admins_per_day: null, max_admins_per_day: 6 })],
        RULES,
      ),
    ).toEqual([]);
  });

  it('uses curated rules.max_sos_admins_per_day when row ceiling is absent', () => {
    const rulesWithSos: SafetyRules = {
      ...RULES,
      max_sos_admins_per_day: { paracetamol: 4, PARACETAMOL: 3 },
    };
    expect(
      checkMaxDailyDose(
        [para(650, { is_sos: true, units_per_admin: 3, admins_per_day: null })],
        rulesWithSos,
      ),
    ).toEqual([
      {
        code: 'MAX_DAILY_DOSE',
        severity: 'block',
        indexes: [0],
        salt: 'paracetamol',
        total_mg: 5850,
        limit_mg: 4000,
        includes_sos: true,
      },
    ]);
  });

  it('flags a single SOS dose that alone exceeds max_daily_mg without guessing a repeat count', () => {
    expect(
      checkMaxDailyDose(
        [para(650, { is_sos: true, units_per_admin: 7, admins_per_day: null })],
        RULES,
      ),
    ).toEqual([
      {
        code: 'MAX_DAILY_DOSE',
        severity: 'block',
        indexes: [0],
        salt: 'paracetamol',
        total_mg: 4550,
        limit_mg: 4000,
        includes_sos: true,
      },
    ]);
  });
});

describe('checkUnchecked (T-057)', () => {
  it('says nothing for a medicine with every fact confirmed', () => {
    expect(checkUnchecked([med(), med({ unchecked: [] })])).toEqual([]);
  });

  it('names the open facts per medicine, always in the same order', () => {
    expect(checkUnchecked([med(), med({ unchecked: ['schedule', 'allergy'] })])).toEqual([
      {
        code: 'NOT_CHECKED',
        severity: 'warn',
        indexes: [1],
        not_checked: ['allergy', 'schedule'],
      },
    ]);
  });

  it('adds the note and changes no other alert', () => {
    const patient: SafetyPatient = { ...ADULT, allergies: ['testamol'] };
    const meds = [para(1000, { units_per_admin: 5 }), med(), med({ schedule: 'X' })];
    const open = meds.map((m) => ({ ...m, unchecked: ['allergy', 'dose', 'schedule'] as const }));
    const run = (medications: SafetyMed[]) =>
      runSafetyChecks({ patient, medications, rules: RULES });
    const withNotes = run(open);
    expect(withNotes.filter((a) => a.code !== 'NOT_CHECKED')).toEqual(run(meds));
    expect(withNotes.filter((a) => a.code === 'NOT_CHECKED')).toHaveLength(3);
    expect(new Set(run(meds).map((a) => a.code))).toEqual(
      new Set(['ALLERGY', 'MAX_DAILY_DOSE', 'DUPLICATE_SALT', 'SCHEDULE_X']),
    );
  });
});

describe('uncheckedWhenTyped (T-057)', () => {
  const typed = (...salts: SafetyMed['salts']) => uncheckedWhenTyped(salts, RULES);
  it('counts the dose as checked only when every salt has a strength and a limit', () => {
    const known = { salt: 'Paracetamol', strength_mg: 500 };
    expect(typed(known)).toEqual(['allergy', 'schedule']);
    for (const salts of [
      [{ salt: 'paracetamol', strength_mg: null }],
      [{ salt: 'testamol', strength_mg: 5 }],
      [known, { salt: 'testamol', strength_mg: 5 }],
    ]) {
      expect(typed(...salts)).toEqual(['allergy', 'dose', 'schedule']);
    }
    // No salt at all: whether it is in the prescription twice is not known either (D-057).
    expect(typed()).toEqual(['allergy', 'dose', 'schedule', 'same_medicine']);
  });
});

describe('needsOverrideReason (D-044)', () => {
  it('asks for a reason for every blocking warning and a duplicate salt, and nothing else', () => {
    const asked = (Object.keys(SEVERITY) as (keyof typeof SEVERITY)[]).filter((code) =>
      needsOverrideReason({ code, severity: SEVERITY[code], indexes: [0] }),
    );
    expect(asked).toEqual(['ALLERGY', 'MAX_DAILY_DOSE', 'DUPLICATE_SALT']);
    expect(SEVERITY.DUPLICATE_SALT).toBe('warn');
  });
});
