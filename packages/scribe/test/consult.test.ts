import type { RxDraft, RxDraftDrug } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import {
  alertKey,
  appliedOverrides,
  approvalBlockers,
  blockerSummary,
  consultSafetyMed,
  runConsultSafety,
  rxEditDiff,
  saltName,
  type MasterDrug,
} from '../src/index';

// Synthetic data only (AGENTS A1.3).
const drug = (over: Partial<RxDraftDrug> = {}): RxDraftDrug => ({
  brand: 'Dolo 650',
  generic_salt: 'Paracetamol 650 mg',
  dose: '1 tablet',
  frequency: 'TDS',
  duration: { value: 5, unit: 'days' },
  route: 'oral',
  instructions: 'after food',
  source_quote: null,
  confidence: null,
  ...over,
});

const rx = (meds: RxDraftDrug[]): RxDraft => ({
  chief_complaints: [],
  diagnosis: [],
  investigations: [],
  advice: [],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: null,
  audio_quality: null,
  medications: meds,
});

const AMOX: MasterDrug = {
  id: 'd-amox',
  brand: 'Mox 500',
  genericSalt: 'Amoxicillin 500 mg',
  strength: '500 mg',
  form: 'capsule',
  schedule: 'H',
  ingredients: [{ salt: 'amoxicillin', strength_mg: 500 }],
  drugClasses: ['penicillins'],
};
const PCM: MasterDrug = {
  id: 'd-pcm',
  brand: 'Dolo 650',
  genericSalt: 'Paracetamol 650 mg',
  strength: '650 mg',
  form: 'tablet',
  schedule: null,
  ingredients: [{ salt: 'paracetamol', strength_mg: 650 }],
  drugClasses: [],
};
const RULES = {
  max_daily_mg: { paracetamol: 4000 },
  allergy_map: { penicillin: ['penicillins'] },
};
function first<T>(xs: readonly T[]): T {
  const x = xs[0];
  if (x === undefined) throw new Error('empty');
  return x;
}

const ALLERGIC = { age_years: 48, weight_kg: 72, allergies: ['Penicillin'] };

describe('saltName', () => {
  it('drops strengths and brackets', () => {
    expect(saltName('Paracetamol 650 mg')).toBe('Paracetamol');
    expect(saltName('Amoxicillin (as trihydrate) 500mg')).toBe('Amoxicillin');
    expect(saltName('Levocetirizine')).toBe('Levocetirizine');
  });
});

describe('consultSafetyMed', () => {
  it('uses master ingredients when the row has a master drug', () => {
    const m = consultSafetyMed(
      AMOX,
      drug({ brand: 'Mox 500', generic_salt: 'Amoxicillin 500 mg', frequency: 'BD' }),
    );
    expect(m).toMatchObject({
      brand: 'Mox 500',
      schedule: 'H',
      drug_classes: ['penicillins'],
      admins_per_day: 2,
    });
    expect(m?.salts).toEqual([{ salt: 'amoxicillin', strength_mg: 500 }]);
  });
  it('falls back to the row salt string with unknown strengths', () => {
    const m = consultSafetyMed(
      null,
      drug({ brand: null, generic_salt: 'Montelukast 10 mg + Levocetirizine 5 mg' }),
    );
    expect(m?.salts).toEqual([
      { salt: 'Montelukast', strength_mg: null },
      { salt: 'Levocetirizine', strength_mg: null },
    ]);
    expect(m?.schedule).toBe('OTC');
  });
  it('returns null when nothing names a salt', () => {
    expect(consultSafetyMed(null, drug({ generic_salt: null }))).toBeNull();
  });
  it('uses the master generic salt when ingredients are missing', () => {
    const m = consultSafetyMed({ ...PCM, ingredients: [] }, drug());
    expect(m?.salts).toEqual([{ salt: 'Paracetamol', strength_mg: null }]);
  });
});

describe('runConsultSafety', () => {
  it('flags an allergy on the right row, after a row without a salt', () => {
    const r = rx([
      drug({ brand: 'Unknown', generic_salt: null }),
      drug({ brand: 'Mox 500', generic_salt: 'Amoxicillin 500 mg' }),
    ]);
    const alerts = runConsultSafety({
      rx: r,
      drugs: [null, AMOX],
      patient: ALLERGIC,
      rules: RULES,
    });
    expect(alerts).toEqual([
      expect.objectContaining({
        code: 'ALLERGY',
        severity: 'block',
        indexes: [1],
        allergen: 'penicillin',
      }),
    ]);
  });
  it('catches a max daily dose from master strengths and an n-n-n pattern', () => {
    const r = rx([drug({ dose: '2 tablets', frequency: 'QID' })]);
    const alerts = runConsultSafety({ rx: r, drugs: [PCM], rules: RULES });
    expect(alerts[0]).toMatchObject({ code: 'MAX_DAILY_DOSE', total_mg: 5200, limit_mg: 4000 });
  });
  it('without patient or rules makes no allergy or dose claim', () => {
    expect(runConsultSafety({ rx: rx([drug()]), drugs: [] })).toEqual([]);
  });
});

describe('approvalBlockers', () => {
  it('blocks on a null dose and an un-overridden allergy, then clears', () => {
    const r = rx([
      drug({ dose: null }),
      drug({ brand: 'Mox 500', generic_salt: 'Amoxicillin 500 mg' }),
    ]);
    const alerts = runConsultSafety({ rx: r, drugs: [PCM, AMOX], patient: ALLERGIC, rules: RULES });
    const blockers = approvalBlockers({ rx: r, alerts, overrides: {} });
    expect(blockers.map((b) => b.kind)).toEqual(['missing', 'override_needed']);
    expect(blockerSummary(blockers)).toBe('1 missing dose · 1 allergy to review');

    const fixed = rx([drug(), drug({ brand: 'Mox 500', generic_salt: 'Amoxicillin 500 mg' })]);
    const alerts2 = runConsultSafety({
      rx: fixed,
      drugs: [PCM, AMOX],
      patient: ALLERGIC,
      rules: RULES,
    });
    const key = alertKey(first(alerts2), fixed);
    expect(key).toBe('ALLERGY|penicillin|mox 500');
    expect(
      approvalBlockers({ rx: fixed, alerts: alerts2, overrides: { [key]: 'tolerated_before' } }),
    ).toEqual([]);
    expect(appliedOverrides(fixed, alerts2, { [key]: 'tolerated_before' })).toEqual([
      { code: 'ALLERGY', reason: 'tolerated_before', rows: 1 },
    ]);
  });
  it('rejects a reason that is not a known code', () => {
    const r = rx([drug({ brand: 'Mox 500', generic_salt: 'Amoxicillin 500 mg' })]);
    const alerts = runConsultSafety({ rx: r, drugs: [AMOX], patient: ALLERGIC, rules: RULES });
    const key = alertKey(first(alerts), r);
    const bad = { [key]: 'because' } as unknown as Record<string, 'tolerated_before'>;
    expect(approvalBlockers({ rx: r, alerts, overrides: bad })).toHaveLength(1);
    expect(appliedOverrides(r, alerts, bad)).toEqual([]);
  });
  it('an override does not carry over to a newly added medicine', () => {
    const one = rx([drug({ brand: 'Mox 500', generic_salt: 'Amoxicillin 500 mg' })]);
    const a1 = runConsultSafety({ rx: one, drugs: [AMOX], patient: ALLERGIC, rules: RULES });
    const overrides = { [alertKey(first(a1), one)]: 'tolerated_before' as const };
    const two = rx([
      ...one.medications,
      drug({ brand: 'Novamox', generic_salt: 'Amoxicillin 250 mg' }),
    ]);
    const a2 = runConsultSafety({
      rx: two,
      drugs: [AMOX, { ...AMOX, brand: 'Novamox' }],
      patient: ALLERGIC,
      rules: RULES,
    });
    expect(approvalBlockers({ rx: two, alerts: a2, overrides }).map((b) => b.kind)).toEqual([
      'override_needed',
    ]);
  });
  it('warn and info alerts never block', () => {
    const r = rx([drug(), drug({ brand: 'Crocin', generic_salt: 'Paracetamol 500 mg' })]);
    const alerts = runConsultSafety({ rx: r, drugs: [PCM, null], rules: RULES });
    expect(alerts.some((a) => a.code === 'DUPLICATE_SALT' && a.severity === 'warn')).toBe(true);
    expect(approvalBlockers({ rx: r, alerts, overrides: {} })).toEqual([]);
  });
  it('unconfirmed ungrounded rows block until kept or removed', () => {
    const r = rx([drug()]);
    const b = approvalBlockers({ rx: r, alerts: [], overrides: {}, unconfirmed: [0, 7] });
    expect(b).toEqual([{ kind: 'unconfirmed', index: 0 }]);
    expect(blockerSummary(b)).toBe('1 medicine to keep or remove');
  });
  it('every required field counts, and a malformed row is invalid', () => {
    const r = rx([drug({ generic_salt: null, dose: null, frequency: null, duration: null })]);
    const s = blockerSummary(approvalBlockers({ rx: r, alerts: [], overrides: {} }));
    expect(s).toBe('1 missing salt · 1 missing dose · 1 missing frequency · 1 missing duration');
    const bad = rx([drug({ dose: '' as unknown as string })]);
    expect(approvalBlockers({ rx: bad, alerts: [], overrides: {} })).toEqual([{ kind: 'invalid' }]);
  });
  it('summarises max dose and plurals', () => {
    const s = blockerSummary([
      { kind: 'missing', index: 0, field: 'dose' },
      { kind: 'missing', index: 1, field: 'dose' },
      { kind: 'override_needed', key: 'k', code: 'MAX_DAILY_DOSE', indexes: [0] },
      { kind: 'unconfirmed', index: 0 },
      { kind: 'unconfirmed', index: 1 },
    ]);
    expect(s).toBe('2 missing doses · 1 dose over the daily limit · 2 medicines to keep or remove');
  });
});

describe('rxEditDiff', () => {
  it('is null without an AI draft', () => {
    expect(rxEditDiff(null, rx([]))).toBeNull();
  });
  it('lists replaced, added and removed values as JSON Pointers', () => {
    const before = rx([
      drug({ dose: null }),
      drug({ brand: 'Azee 500', generic_salt: 'Azithromycin 500 mg' }),
    ]);
    const after = rx([drug()]);
    after.advice = [{ text: 'Steam inhalation', source_quote: null }];
    expect(rxEditDiff(before, after)).toEqual([
      { op: 'add', path: '/advice/0', after: { text: 'Steam inhalation', source_quote: null } },
      { op: 'replace', path: '/medications/0/dose', before: null, after: '1 tablet' },
      { op: 'remove', path: '/medications/1', before: before.medications[1] },
    ]);
  });
  it('escapes pointer characters and diffs object keys', () => {
    const a = { ...rx([]), follow_up: { after_days: 3, condition: null, source_quote: null } };
    const b = { ...rx([]), follow_up: null };
    expect(rxEditDiff(a, b)).toEqual([
      { op: 'replace', path: '/follow_up', before: a.follow_up, after: null },
    ]);
    const x = { 'a/b': 1, 'c~': 2 } as unknown as RxDraft;
    const y = { 'a/b': 2, d: 1 } as unknown as RxDraft;
    expect(rxEditDiff(x, y)).toEqual([
      { op: 'replace', path: '/a~1b', before: 1, after: 2 },
      { op: 'remove', path: '/c~0', before: 2 },
      { op: 'add', path: '/d', after: 1 },
    ]);
  });
});
