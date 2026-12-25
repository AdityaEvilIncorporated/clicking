import { describe, expect, it } from 'vitest';
import { EditDiffSchema, PrescriptionSchema } from '../index';
import { CLINIC_A, DOCTOR_USER, ENCOUNTER_1, NOW, RX_1, drug, rx } from './fixtures';

const base = {
  id: RX_1,
  clinic_id: CLINIC_A,
  encounter_id: ENCOUNTER_1,
  version: 1,
  status: 'draft',
  structured_rx: rx(),
  ai_draft_rx: rx(),
  edit_diff: null,
  approved_at: null,
  approved_by: null,
  created_at: NOW,
};
const approved = {
  ...base,
  status: 'approved',
  approved_at: NOW,
  approved_by: DOCTOR_USER,
  edit_diff: [],
};

describe('PrescriptionSchema', () => {
  it('accepts a draft with a null dose', () => {
    const draft = { ...base, structured_rx: rx({ medications: [drug({ dose: null })] }) };
    expect(PrescriptionSchema.safeParse(draft).success).toBe(true);
  });

  it('accepts an approved, complete prescription and a manual one without an AI draft', () => {
    expect(PrescriptionSchema.safeParse(approved).success).toBe(true);
    expect(
      PrescriptionSchema.safeParse({ ...approved, ai_draft_rx: null, edit_diff: null }).success,
    ).toBe(true);
  });

  it('rejects an approved prescription that still has a null dose', () => {
    const result = PrescriptionSchema.safeParse({
      ...approved,
      structured_rx: rx({ medications: [drug({ dose: null })] }),
    });
    expect(result.success).toBe(false);
    expect(
      result.error?.issues.some((i) => i.path.join('.') === 'structured_rx.medications.0.dose'),
    ).toBe(true);
  });

  it('rejects approved without approver/time, and a draft carrying approval fields', () => {
    expect(PrescriptionSchema.safeParse({ ...approved, approved_by: null }).success).toBe(false);
    expect(PrescriptionSchema.safeParse({ ...approved, approved_at: null }).success).toBe(false);
    expect(PrescriptionSchema.safeParse({ ...base, approved_at: NOW }).success).toBe(false);
  });

  it('allows a copied dose to confirm on a draft only (T-144)', () => {
    expect(PrescriptionSchema.safeParse({ ...base, doses_to_confirm: [0] }).success).toBe(true);
    expect(PrescriptionSchema.safeParse({ ...approved, doses_to_confirm: [0] }).success).toBe(
      false,
    );
  });

  it('rejects version 0 and an unknown status', () => {
    expect(PrescriptionSchema.safeParse({ ...base, version: 0 }).success).toBe(false);
    expect(PrescriptionSchema.safeParse({ ...base, status: 'printed' }).success).toBe(false);
  });
});

describe('EditDiffSchema', () => {
  it('accepts add, remove and replace entries', () => {
    const diff = [
      { op: 'replace', path: '/medications/0/dose', before: null, after: '1 tablet' },
      { op: 'add', path: '/medications/1', after: drug() },
      { op: 'remove', path: '/investigations/0', before: { name: 'CBC', source_quote: null } },
    ];
    expect(EditDiffSchema.safeParse(diff).success).toBe(true);
  });

  it('rejects malformed entries', () => {
    expect(EditDiffSchema.safeParse([{ op: 'move', path: '/a', after: 1 }]).success).toBe(false);
    expect(
      EditDiffSchema.safeParse([
        { op: 'replace', path: 'medications.0.dose', before: null, after: 'x' },
      ]).success,
    ).toBe(false);
    expect(EditDiffSchema.safeParse([{ op: 'replace', path: '/a', after: 'x' }]).success).toBe(
      false,
    );
    expect(EditDiffSchema.safeParse([{ op: 'add', path: '/a' }]).success).toBe(false);
    expect(
      EditDiffSchema.safeParse([{ op: 'remove', path: '/a', before: 1, after: 2 }]).success,
    ).toBe(false);
  });
});
