import {
  asRole,
  attempt,
  buildWorld,
  openStack,
  refreshMirror,
  type World,
} from '@clinic-os/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/*
 * Cross-clinic isolation for all three billing dock tables (AGENTS A1.2):
 * - dk_billing_invoices
 * - dk_billing_line_items
 * - dk_billing_refunds
 */

const DOCK = 'billing';
const TABLES = ['dk_billing_invoices', 'dk_billing_line_items', 'dk_billing_refunds'] as const;
const s = openStack();
const owner = s.patient;
const app = s.patientApp;
let w: World;
let invoiceA: string;
let invoiceB: string;

beforeAll(async () => {
  w = await buildWorld(s);
  const [invA] = await owner<{ id: string }[]>`
    INSERT INTO public.dk_billing_invoices (
      clinic_id, encounter_id, patient_id, invoice_number, invoice_date, seq_number,
      status, payment_method, subtotal_paise, cgst_paise, sgst_paise, total_paise, paid_paise,
      refunded_paise, issued_by, paid_at
    )
    VALUES (
      ${w.a.clinicId}, ${w.a.encounterId}, ${w.a.patientId}, 'INV-20261221-0001', '2026-12-21', 1,
      'paid', 'upi', 50000, 0, 0, 50000, 50000, 0, ${w.a.ownerId}, now()
    )
    RETURNING id`;
  const [invB] = await owner<{ id: string }[]>`
    INSERT INTO public.dk_billing_invoices (
      clinic_id, encounter_id, patient_id, invoice_number, invoice_date, seq_number,
      status, payment_method, subtotal_paise, cgst_paise, sgst_paise, total_paise, paid_paise,
      refunded_paise, issued_by, paid_at
    )
    VALUES (
      ${w.b.clinicId}, ${w.b.encounterId}, ${w.b.patientId}, 'INV-20261221-0001', '2026-12-21', 1,
      'paid', 'cash', 60000, 0, 0, 60000, 60000, 0, ${w.b.ownerId}, now()
    )
    RETURNING id`;

  invoiceA = invA?.id ?? '';
  invoiceB = invB?.id ?? '';

  await owner`
    INSERT INTO public.dk_billing_line_items (
      clinic_id, invoice_id, category, description, quantity, unit_price_paise,
      gst_bps, taxable_paise, cgst_paise, sgst_paise, line_total_paise, sort_order
    )
    VALUES
      (${w.a.clinicId}, ${invoiceA}, 'consultation', 'OPD Consult A', 1, 50000, 0, 50000, 0, 0, 50000, 0),
      (${w.b.clinicId}, ${invoiceB}, 'consultation', 'OPD Consult B', 1, 60000, 0, 60000, 0, 0, 60000, 0)`;

  await owner`
    INSERT INTO public.dk_billing_refunds (
      clinic_id, invoice_id, amount_paise, method, reason, refunded_by
    )
    VALUES
      (${w.a.clinicId}, ${invoiceA}, 5000, 'cash', 'Partial adjust A', ${w.a.ownerId}),
      (${w.b.clinicId}, ${invoiceB}, 6000, 'cash', 'Partial adjust B', ${w.b.ownerId})`;
});

afterAll(async () => {
  await s.end();
});

const asA = () => ({ userId: w.a.ownerId, clinicId: w.a.clinicId });
const countAs = (table: string, ctx: { userId: string; clinicId: string }) =>
  asRole(
    app,
    ctx,
    async (q) => (await q.unsafe(`SELECT count(*)::int AS n FROM public.${table}`))[0]?.n,
  );

describe('billing dock tables isolation', () => {
  it('forces RLS and installs only dock_isolation + migration_owner on every table', async () => {
    for (const table of TABLES) {
      const [t] =
        await owner`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ${table}`;
      expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      const policies = await owner<{ policyname: string }[]>`
        SELECT policyname FROM pg_policies WHERE tablename = ${table} ORDER BY policyname`;
      expect(policies.map((p) => p.policyname)).toEqual(['dock_isolation', 'migration_owner']);
    }
  });

  it('denies every table while the clinic lacks the billing dock', async () => {
    for (const table of TABLES) {
      expect(await countAs(table, asA())).toBe(0);
    }
    const ins = await asRole(app, asA(), (q) =>
      attempt(
        q,
        `INSERT INTO public.dk_billing_invoices (
          clinic_id, patient_id, invoice_number, invoice_date, seq_number,
          subtotal_paise, cgst_paise, sgst_paise, total_paise, issued_by
        ) VALUES ($1, $2, 'INV-BLOCKED', '2026-12-21', 99, 10000, 0, 0, 10000, $3)`,
        [w.a.clinicId, w.a.patientId, w.a.ownerId],
      ),
    );
    expect(ins.code).toBe('42501');
  });

  it('isolates Clinic A from Clinic B rows once enabled across all three tables', async () => {
    for (const c of [w.a, w.b]) {
      await s.control`
        INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
        VALUES (${c.clinicId}, ${DOCK}, true, 'override')
        ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
      await refreshMirror(s, c.clinicId);
    }

    const res = await asRole(app, asA(), async (q) => ({
      invRows: await q.unsafe('SELECT clinic_id FROM public.dk_billing_invoices'),
      itemRows: await q.unsafe('SELECT clinic_id FROM public.dk_billing_line_items'),
      refundRows: await q.unsafe('SELECT clinic_id FROM public.dk_billing_refunds'),
      insBInv: await attempt(
        q,
        `INSERT INTO public.dk_billing_invoices (
          clinic_id, patient_id, invoice_number, invoice_date, seq_number,
          subtotal_paise, cgst_paise, sgst_paise, total_paise, issued_by
        ) VALUES ($1, $2, 'INV-CROSS', '2026-12-21', 99, 10000, 0, 0, 10000, $3)`,
        [w.b.clinicId, w.b.patientId, w.a.ownerId],
      ),
      insBItem: await attempt(
        q,
        `INSERT INTO public.dk_billing_line_items (
          clinic_id, invoice_id, category, description, quantity, unit_price_paise,
          gst_bps, taxable_paise, cgst_paise, sgst_paise, line_total_paise, sort_order
        ) VALUES ($1, $2, 'other', 'Hack', 1, 100, 0, 100, 0, 0, 100, 9)`,
        [w.b.clinicId, invoiceB],
      ),
      insBRefund: await attempt(
        q,
        `INSERT INTO public.dk_billing_refunds (
          clinic_id, invoice_id, amount_paise, method, reason, refunded_by
        ) VALUES ($1, $2, 100, 'cash', 'Hack', $3)`,
        [w.b.clinicId, invoiceB, w.a.ownerId],
      ),
      updBInv: await attempt(
        q,
        `UPDATE public.dk_billing_invoices SET note = 'hijack' WHERE clinic_id = $1`,
        [w.b.clinicId],
      ),
      delBRefund: await attempt(
        q,
        `DELETE FROM public.dk_billing_refunds WHERE clinic_id = $1`,
        [w.b.clinicId],
      ),
      moveInvToB: await attempt(
        q,
        `UPDATE public.dk_billing_invoices SET clinic_id = $1 WHERE clinic_id = $2`,
        [w.b.clinicId, w.a.clinicId],
      ),
    }));

    expect(res.invRows.length).toBe(1);
    expect(res.invRows.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);
    expect(res.itemRows.length).toBe(1);
    expect(res.itemRows.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);
    expect(res.refundRows.length).toBe(1);
    expect(res.refundRows.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);

    expect(res.insBInv.code).toBe('42501');
    expect(res.insBItem.code).toBe('42501');
    expect(res.insBRefund.code).toBe('42501');
    expect(res.updBInv.count).toBe(0);
    expect(res.delBRefund.count).toBe(0);
    expect(res.moveInvToB.code).toBe('42501');
  });

  it('closes every table again when the billing dock is switched off', async () => {
    await s.control`UPDATE clinic_dock_overrides SET enabled = false WHERE clinic_id = ${w.a.clinicId} AND dock_id = ${DOCK}`;
    await refreshMirror(s, w.a.clinicId);
    for (const table of TABLES) {
      expect(await countAs(table, asA())).toBe(0);
    }
  });
});
