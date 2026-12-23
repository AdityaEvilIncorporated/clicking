import { describe, expect, it } from 'vitest';
import { DockManifestSchema, EntitlementSchema, OutboxEventSchema } from '../index';
import { CLINIC_A, DOCTOR_USER, ENCOUNTER_1, NOW, PATIENT_1, RX_1, id } from './fixtures';

describe('OutboxEventSchema', () => {
  const env = {
    id: id(50),
    clinic_id: CLINIC_A,
    idempotency_key: 'encounter-0001-created',
    occurred_at: NOW,
    version: 1,
  };
  const created = {
    ...env,
    type: 'encounter.created',
    payload: {
      encounter_id: ENCOUNTER_1,
      patient_id: PATIENT_1,
      doctor_id: null,
      token_number: 14,
    },
  };
  const approved = {
    ...env,
    type: 'rx.approved',
    payload: {
      prescription_id: RX_1,
      encounter_id: ENCOUNTER_1,
      patient_id: PATIENT_1,
      prescription_version: 1,
      approved_by: DOCTOR_USER,
    },
  };
  const paid = {
    ...env,
    type: 'invoice.paid',
    payload: {
      invoice_id: id(60),
      patient_id: PATIENT_1,
      encounter_id: ENCOUNTER_1,
      amount_paise: 50000,
      currency: 'INR',
      method: 'upi',
    },
  };
  const lab = ['lab.ordered', 'lab.resulted', 'lab.shared'].map((type) => ({
    ...env,
    type,
    payload: { order_id: id(70), patient_id: PATIENT_1, encounter_id: null },
  }));
  const events = [created, approved, paid, ...lab];

  it.each(events.map((e) => [e.type, e]))('accepts %s', (_t, e) => {
    expect(OutboxEventSchema.safeParse(e).success).toBe(true);
  });

  it('rejects an unknown event type', () => {
    expect(OutboxEventSchema.safeParse({ ...created, type: 'encounter.deleted' }).success).toBe(
      false,
    );
  });

  it('rejects a payload that does not match its type', () => {
    expect(OutboxEventSchema.safeParse({ ...created, type: 'rx.approved' }).success).toBe(false);
  });

  it('rejects a lab event that carries a test name', () => {
    expect(
      OutboxEventSchema.safeParse({
        ...lab[0],
        payload: { ...lab[0]?.payload, test_name: 'Made-up test' },
      }).success,
    ).toBe(false);
  });

  it('rejects PII smuggled into a payload', () => {
    expect(
      OutboxEventSchema.safeParse({
        ...created,
        payload: { ...created.payload, patient_name: 'Test Patient' },
      }).success,
    ).toBe(false);
  });

  it('rejects fractional or zero amounts, non-INR, and a short idempotency key', () => {
    const inv = paid;
    const pay = paid.payload;
    expect(
      OutboxEventSchema.safeParse({ ...inv, payload: { ...pay, amount_paise: 499.5 } }).success,
    ).toBe(false);
    expect(
      OutboxEventSchema.safeParse({ ...inv, payload: { ...pay, amount_paise: 0 } }).success,
    ).toBe(false);
    expect(
      OutboxEventSchema.safeParse({ ...inv, payload: { ...pay, currency: 'USD' } }).success,
    ).toBe(false);
    expect(OutboxEventSchema.safeParse({ ...inv, idempotency_key: 'x' }).success).toBe(false);
    expect(OutboxEventSchema.safeParse({ ...inv, version: 2 }).success).toBe(false);
  });
});

describe('DockManifestSchema', () => {
  const manifest = {
    id: 'reception-queue',
    name: 'Reception Queue',
    version: '0.1.0',
    tier: 'mvp',
    description: 'Walk-in tokens and the live queue.',
    routes: [{ path: '/reception', title: 'Reception' }],
    sidebar: [{ label: 'Reception', path: '/reception', icon: 'users' }],
    slots: ['reception.left-pane'],
    capabilities: { provides: ['queue.issue_token'], requires: ['payments.record'] },
    events: { emits: ['encounter.created'], consumes: ['rx.approved'] },
    tables: ['dk_reception_queue_tokens'],
    meters: [{ key: 'tokens_issued', label: 'Tokens issued', unit: 'tokens' }],
  };

  it('accepts a valid manifest', () => {
    expect(DockManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it('accepts an empty shell dock', () => {
    const shell = {
      ...manifest,
      id: 'abdm',
      tier: 'shell',
      routes: [],
      sidebar: [],
      slots: [],
      tables: [],
      meters: [],
      capabilities: { provides: [], requires: [] },
      events: { emits: [], consumes: [] },
    };
    expect(DockManifestSchema.safeParse(shell).success).toBe(true);
  });

  it('rejects tables without the dk_<dock>_ prefix', () => {
    expect(DockManifestSchema.safeParse({ ...manifest, tables: ['tokens'] }).success).toBe(false);
    expect(
      DockManifestSchema.safeParse({ ...manifest, tables: ['dk_fee_tally_bills'] }).success,
    ).toBe(false);
    expect(
      DockManifestSchema.safeParse({ ...manifest, tables: ['dk_reception_queue_'] }).success,
    ).toBe(false);
  });

  it('rejects a sidebar item pointing outside the dock routes', () => {
    expect(
      DockManifestSchema.safeParse({
        ...manifest,
        sidebar: [{ label: 'X', path: '/billing', icon: 'receipt' }],
      }).success,
    ).toBe(false);
  });

  it('rejects bad id, version, capability, event and icon', () => {
    expect(DockManifestSchema.safeParse({ ...manifest, id: 'Reception_Queue' }).success).toBe(
      false,
    );
    expect(DockManifestSchema.safeParse({ ...manifest, version: '1.0' }).success).toBe(false);
    expect(
      DockManifestSchema.safeParse({
        ...manifest,
        capabilities: { provides: ['payments'], requires: [] },
      }).success,
    ).toBe(false);
    expect(
      DockManifestSchema.safeParse({
        ...manifest,
        events: { emits: ['patient.updated'], consumes: [] },
      }).success,
    ).toBe(false);
    expect(
      DockManifestSchema.safeParse({
        ...manifest,
        sidebar: [{ label: 'R', path: '/reception', icon: 'Users Icon' }],
      }).success,
    ).toBe(false);
  });
});

describe('EntitlementSchema', () => {
  const ent = {
    clinic_id: CLINIC_A,
    dock_id: 'ambient-scribe',
    enabled: true,
    source: 'plan',
    meters: [{ key: 'scribe_minutes', period: 'month', limit: 3000, used: 120 }],
    expires_at: null,
  };
  it('accepts plan, unlimited and trial entitlements', () => {
    expect(EntitlementSchema.safeParse(ent).success).toBe(true);
    expect(
      EntitlementSchema.safeParse({ ...ent, meters: [{ ...ent.meters[0], limit: null }] }).success,
    ).toBe(true);
    expect(EntitlementSchema.safeParse({ ...ent, source: 'trial', expires_at: NOW }).success).toBe(
      true,
    );
  });
  it('rejects a trial with no expiry, negative usage, or an unknown source', () => {
    expect(EntitlementSchema.safeParse({ ...ent, source: 'trial' }).success).toBe(false);
    expect(
      EntitlementSchema.safeParse({ ...ent, meters: [{ ...ent.meters[0], used: -1 }] }).success,
    ).toBe(false);
    expect(EntitlementSchema.safeParse({ ...ent, source: 'pro' }).success).toBe(false);
  });
});
