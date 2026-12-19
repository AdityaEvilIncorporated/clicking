import { describe, expect, it } from 'vitest';
import { ApprovableRxSchema, RxDraftSchema, missingForApproval } from '@clinic-os/schemas';
import { loadCases, loadFormulary } from '../load';
import { EXPECTED_CASE_COUNT, validateGold } from '../validate-gold';

// Synthetic gold set only (D-004).
const cases = loadCases();
const formulary = loadFormulary();

describe('gold set', () => {
  it(`has ${EXPECTED_CASE_COUNT} cases and passes every gold check`, () => {
    expect(cases).toHaveLength(EXPECTED_CASE_COUNT);
    expect(validateGold(cases, formulary)).toEqual([]);
  });

  it('every expected draft validates against RxDraftSchema from @clinic-os/schemas', () => {
    for (const c of cases) {
      const r = RxDraftSchema.safeParse(c.expected);
      expect(r.success, c.id).toBe(true);
    }
  });

  it('generic_salt is null on every gold medicine (D-007), so no gold draft is approvable as-is', () => {
    for (const c of cases) {
      for (const m of c.expected.medications) expect(m.generic_salt, c.id).toBeNull();
      if (c.expected.medications.length > 0) {
        expect(ApprovableRxSchema.safeParse(c.expected).success, c.id).toBe(false);
        expect(missingForApproval(c.expected).length, c.id).toBeGreaterThan(0);
      }
    }
  });

  it('unspoken-dose cases leave dose, frequency or duration null', () => {
    const tagged = cases.filter((c) => c.tags.includes('unspoken-dose'));
    expect(tagged.length).toBeGreaterThanOrEqual(10);
    for (const c of tagged) {
      const gaps = missingForApproval(c.expected).filter((m) => m.field !== 'generic_salt');
      expect(gaps.length, c.id).toBeGreaterThan(0);
    }
  });

  it('prior medicines mentioned by a patient or relative are never prescribed in the same case', () => {
    const changeOfMind = new Set(['c038']);
    for (const c of cases) {
      if (changeOfMind.has(c.id)) continue;
      const brands = c.expected.medications.map((m) => (m.brand ?? '').toLowerCase());
      for (const p of c.expected.prior_meds_mentioned_not_prescribed) {
        expect(brands, `${c.id}: ${p.name}`).not.toContain(p.name.toLowerCase());
      }
    }
  });

  it('rejects a gold case whose quote is not verbatim or whose salt is filled', () => {
    const [first, ...rest] = cases;
    if (!first) throw new Error('no cases');
    const bad = structuredClone(first);
    const med = bad.expected.medications[0];
    if (!med) throw new Error('first case has no medicine');
    med.generic_salt = 'Paracetamol 650 mg';
    med.source_quote = 'words nobody said';
    const errors = validateGold([bad, ...rest], formulary);
    expect(errors.some((e) => e.includes('generic_salt must be null'))).toBe(true);
    expect(errors.some((e) => e.includes('not verbatim'))).toBe(true);
  });
});
