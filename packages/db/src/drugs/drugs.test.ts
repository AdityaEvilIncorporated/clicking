// Pure matcher helpers (no database). Synthetic data only.
import { describe, expect, it } from 'vitest';
import {
  bandFor,
  isRelevant,
  normalizeDrugQuery,
  numbersIn,
  scoreCandidate,
  stagesFor,
  strengthMatch,
  sumOfStrengths,
  toSafetyMed,
  UNKNOWN_SALT,
  knownSalt,
  type CandidateSignals,
  type DrugRow,
} from './index';

describe('normalizeDrugQuery', () => {
  it.each([
    ['Tab. Dolo 650 mg', 'dolo650', 650],
    ['Pan - D', 'pand', null],
    ['Augmentin 625', 'augmentin625', 625],
    ['syrup calpol 250mg/5ml', 'calpol2505', 5],
    ['Glyco met GP 2', 'glycometgp2', 2],
    ['Telma-H 40', 'telmah40', 40],
    ['tablet', '', null],
    ['Tab G 5', 'g5', 5],
    ['  ', '', null],
  ])('%j', (text, key, strength) => {
    expect(normalizeDrugQuery(text)).toEqual({ key, strength });
  });
});

describe('grams and sums (T-140)', () => {
  it.each([
    ['Monocef 1g', 1000],
    ['Monocef 1 g', 1000],
    ['Monocef 1 gram', 1000],
    ['Monocef 0.5gm', 500],
  ])('%j', (text, strength) => {
    expect(normalizeDrugQuery(text)).toMatchObject({ strength, inGrams: true });
  });

  it.each([
    ['500 mg + 125 mg', 2, 625],
    ['1 g + 500 mg', 2, 1500],
    ['400 mg/5 mL + 57 mg/5 mL', 2, 457],
    ['400 mg/5 mL + 57 mg/ml', 2, null],
    ['500 mg + 250 IU', 2, null],
    ['500 mg + 5 mcg', 2, null],
    ['500 mg + 125 mg', 3, null],
    ['500 mg', 1, null],
    [null, 2, null],
  ])('sum of %j', (text, substances, sum) => {
    expect(sumOfStrengths(text, substances)).toBe(sum);
  });
});

describe('numbersIn', () => {
  it.each([
    ['Glycomet GP 2', [2]],
    ['500 mg + 12.5 mg', [500, 12.5]],
    ['Combiflam', []],
    [null, []],
  ] as const)('%j', (t, want) => expect(numbersIn(t)).toEqual(want));
});

const base: CandidateSignals = {
  trgm: 0,
  exact: false,
  phonetic: false,
  prior: 0,
  inFormulary: false,
  strengthMatch: 0.5,
};

describe('scoring', () => {
  it.each([
    ['exact + strength', { exact: true, strengthMatch: 1 }, 0.85, 'GREEN'],
    ['exact, strength differs', { exact: true, strengthMatch: 0 }, 0.7, 'RED'],
    [
      // Only similar to a brand the doctor often uses: it may be another real brand (T-057).
      'strong fuzzy + formulary',
      { trgm: 0.9, phonetic: true, strengthMatch: 1, prior: 1 },
      0.955,
      'AMBER',
    ],
    ['fuzzy, no strength spoken', { trgm: 0.8, phonetic: true }, 0.685, 'RED'],
    ['amber', { trgm: 0.7, phonetic: true, strengthMatch: 1, prior: 0.3 }, 0.76, 'AMBER'],
    [
      'high score but strength unknown',
      { trgm: 1, phonetic: true, strengthMatch: 0.5, prior: 1 },
      0.925,
      'AMBER',
    ],
  ] as const)('%s', (_n, over, score, band) => {
    const s = { ...base, ...over };
    expect(scoreCandidate(s)).toBe(score);
    expect(bandFor(scoreCandidate(s), s)).toBe(band);
  });

  it.each([
    [{ exact: true }, true, ['exact']],
    [{ phonetic: true }, true, ['phonetic']],
    [{ trgm: 0.3 }, true, ['trigram']],
    [{ trgm: 0.25 }, false, []],
    [{ trgm: 0.25, inFormulary: true }, true, ['formulary']],
    [{ trgm: 0.1, inFormulary: true }, false, ['formulary']],
  ] as const)('relevance and stages %j', (over, relevant, stages) => {
    const s = { ...base, ...over };
    expect(isRelevant(s)).toBe(relevant);
    expect(stagesFor(s)).toEqual(stages);
  });

  it.each([
    [null, [], false, 1],
    [null, [650], true, 0.5],
    [650, [650], true, 1],
    [500, [650], true, 0],
  ] as const)('strengthMatch(%j, %j, %j) = %j', (q, nums, hasNum, want) => {
    expect(strengthMatch(q, nums, hasNum)).toBe(want);
  });
});

describe('toSafetyMed', () => {
  const drug: DrugRow = {
    id: '00000000-0000-4000-8000-000000000001',
    clinic_id: null,
    brand_name: 'Combiflam',
    generic_salt: 'ibuprofen + paracetamol',
    strength: '400 mg + 325 mg',
    dosage_form: 'tablet',
    schedule: null,
    source: 'brand_csv',
    ingredients: [
      { salt: 'ibuprofen', strength_mg: 400 },
      { salt: 'paracetamol', strength_mg: 325 },
    ],
    drug_classes: ['nsaids'],
  };
  it('maps ingredients and NULL schedule → OTC', () => {
    expect(toSafetyMed(drug, { units_per_admin: 1, admins_per_day: 3 })).toEqual({
      brand: 'Combiflam',
      salts: drug.ingredients,
      schedule: 'OTC',
      drug_classes: ['nsaids'],
      form: 'tablet',
      units_per_admin: 1,
      admins_per_day: 3,
    });
  });
  it('falls back to generic_salt with unknown strengths', () => {
    const med = toSafetyMed(
      { ...drug, ingredients: [], schedule: 'H1' },
      { units_per_admin: null, admins_per_day: null },
    );
    expect(med.salts).toEqual([
      { salt: 'ibuprofen', strength_mg: null },
      { salt: 'paracetamol', strength_mg: null },
    ]);
    expect(med.schedule).toBe('H1');
  });
  it('treats UNKNOWN_SALT custom brands as unchecked with empty salts (D-057)', () => {
    const med = toSafetyMed(
      {
        ...drug,
        clinic_id: '00000000-0000-4000-8000-0000000000a1',
        brand_name: 'Local Herbal Drop',
        generic_salt: UNKNOWN_SALT,
        ingredients: [],
        drug_classes: [],
        source: 'custom',
        schedule: null,
      },
      { units_per_admin: 1, admins_per_day: 2 },
    );
    expect(med.salts).toEqual([]);
    expect(med.unchecked).toEqual(['allergy', 'dose', 'schedule', 'same_medicine']);
  });

  it("says that nobody checked the schedule of a clinic's own brand", () => {
    const own = { ...drug, source: 'custom', schedule: null, unchecked: [] };
    const once = { units_per_admin: 1, admins_per_day: 1 };
    expect(toSafetyMed(own, once).unchecked).toEqual(['schedule']);
    expect(toSafetyMed({ ...own, schedule: 'H1' }, once).unchecked).toEqual([]);
  });

  it('never gives "Not checked" as a salt', () => {
    expect(knownSalt(UNKNOWN_SALT)).toBeNull();
    expect(knownSalt('paracetamol')).toBe('paracetamol');
  });
});
