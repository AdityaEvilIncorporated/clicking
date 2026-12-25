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
 * Cross-clinic isolation for every billing dock table (AGENTS A1.2):
 * - dk_billing_invoices
 * - dk_billing_line_items
 * - dk_billing_payments
 * - dk_billing_refunds
 * - dk_billing_day_closes
 * - dk_billing_cash_outs
 */

const DOCK = 'billing';
const TABLES = [
  'dk_billing_invoices',
  'dk_billing_line_items',
  'dk_billing_payments',
  'dk_billing_refunds',
  'dk_billing_day_closes',
  'dk_billing_cash_outs',
] as const;
/** Readable, never writable, while the dock is off (T-123). Day closes and cash paid out are not. */
const RECORDS: readonly string[] = TABLES.slice(0, 4);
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
      subtotal_paise, cgst_paise, sgst_paise, total_paise, issued_by
    )
    VALUES (
      ${w.a.clinicId}, ${w.a.encounterId}, ${w.a.patientId}, 'INV-20261221-0001', '2026-12-21', 1,
      50000, 0, 0, 50000, ${w.a.ownerId}
    )
    RETURNING id`;
  const [invB] = await owner<{ id: string }[]>`
    INSERT INTO public.dk_billing_invoices (
      clinic_id, encounter_id, patient_id, invoice_number, invoice_date, seq_number,
      subtotal_paise, cgst_paise, sgst_paise, total_paise, issued_by
    )
    VALUES (
      ${w.b.clinicId}, ${w.b.encounterId}, ${w.b.patientId}, 'INV-20261221-0001', '2026-12-21', 1,
      60000, 0, 0, 60000, ${w.b.ownerId}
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
    INSERT INTO public.dk_billing_payments (clinic_id, invoice_id, method, amount_paise, received_by)
    VALUES
      (${w.a.clinicId}, ${invoiceA}, 'upi', 50000, ${w.a.ownerId}),
      (${w.b.clinicId}, ${invoiceB}, 'cash', 60000, ${w.b.ownerId})`;

  await owner`
    INSERT INTO public.dk_billing_refunds (
      clinic_id, invoice_id, amount_paise, method, reason, refunded_by
    )
    VALUES
      (${w.a.clinicId}, ${invoiceA}, 5000, 'cash', 'Partial adjust A', ${w.a.ownerId}),
      (${w.b.clinicId}, ${invoiceB}, 6000, 'cash', 'Partial adjust B', ${w.b.ownerId})`;

  for (const c of [w.a, w.b]) {
    await owner`
      INSERT INTO public.dk_billing_day_closes (
        clinic_id, business_date, opening_cash_paise, cash_received_paise, cash_refunded_paise,
        expected_cash_paise, counted_cash_paise, difference_paise, closed_by
      )
      VALUES (${c.clinicId}, '2026-12-01', 1000, 0, 0, 1000, 1000, 0, ${c.ownerId})`;
    await owner`
      INSERT INTO public.dk_billing_cash_outs (clinic_id, amount_paise, purpose, paid_by)
      VALUES (${c.clinicId}, 100, 'Printer paper', ${c.ownerId})`;
  }
});

afterAll(async () => {
  await s.end();
});

const asA = () => ({ userId: w.a.ownerId, clinicId: w.a.clinicId });
const clinicsSeen = (table: string, ctx: { userId: string; clinicId: string }) =>
  asRole(app, ctx, async (q) =>
    (await q.unsafe(`SELECT clinic_id FROM public.${table}`)).map((r) => String(r.clinic_id)),
  );

/** While the dock is off: the own clinic's bills can be read, and no row can be written. */
async function expectReadOnly() {
  for (const table of TABLES) {
    expect([table, await clinicsSeen(table, asA())]).toEqual([
      table,
      RECORDS.includes(table) ? [w.a.clinicId] : [],
    ]);
  }
  await asRole(app, asA(), async (q) => {
    for (const [c, invoice] of [
      [w.a, invoiceA],
      [w.b, invoiceB],
    ] as const) {
      const inserts: [string, unknown[]][] = [
        [
          `INSERT INTO public.dk_billing_invoices (
             clinic_id, patient_id, invoice_number, invoice_date, seq_number,
             subtotal_paise, cgst_paise, sgst_paise, total_paise, issued_by
           ) VALUES ($1, $2, 'INV-BLOCKED', '2026-12-21', 99, 10000, 0, 0, 10000, $3)`,
          [c.clinicId, c.patientId, w.a.ownerId],
        ],
        [
          `INSERT INTO public.dk_billing_line_items (
             clinic_id, invoice_id, category, description, quantity, unit_price_paise,
             gst_bps, taxable_paise, cgst_paise, sgst_paise, line_total_paise, sort_order
           ) VALUES ($1, $2, 'other', 'Blocked', 1, 100, 0, 100, 0, 0, 100, 9)`,
          [c.clinicId, invoice],
        ],
        [
          `INSERT INTO public.dk_billing_payments (clinic_id, invoice_id, method, amount_paise, received_by)
           VALUES ($1, $2, 'cash', 100, $3)`,
          [c.clinicId, invoice, w.a.ownerId],
        ],
        [
          `INSERT INTO public.dk_billing_refunds (clinic_id, invoice_id, amount_paise, method, reason, refunded_by)
           VALUES ($1, $2, 100, 'cash', 'Blocked', $3)`,
          [c.clinicId, invoice, w.a.ownerId],
        ],
      ];
      for (const [text, params] of inserts) {
        expect([text, (await attempt(q, text, params)).ok]).toEqual([text, false]);
      }
    }
    for (const table of ['dk_billing_invoices', 'dk_billing_line_items']) {
      const upd = await attempt(q, `UPDATE public.${table} SET clinic_id = clinic_id`);
      expect([table, upd]).toEqual([table, { ok: true, count: 0 }]);
      const del = await attempt(q, `DELETE FROM public.${table}`);
      expect([table, del]).toEqual([table, { ok: true, count: 0 }]);
    }
    for (const table of ['dk_billing_payments', 'dk_billing_refunds']) {
      for (const text of [
        `UPDATE public.${table} SET amount_paise = 1`,
        `DELETE FROM public.${table}`,
      ]) {
        expect([text, (await attempt(q, text)).code]).toEqual([text, '42501']);
      }
    }
  });
}

describe('billing dock tables isolation', () => {
  it('forces RLS and installs only dock_isolation, migration_owner and the old records policy', async () => {
    for (const table of TABLES) {
      const [t] =
        await owner`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ${table}`;
      expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      const policies = await owner<{ policyname: string }[]>`
        SELECT policyname FROM pg_policies WHERE tablename = ${table} ORDER BY policyname`;
      expect(policies.map((p) => p.policyname)).toEqual([
        'dock_isolation',
        'migration_owner',
        ...(RECORDS.includes(table) ? ['old_records_read'] : ['owner_download']),
      ]);
    }
  });

  it('shows old bills, and takes nothing new, while the clinic lacks the billing dock', async () => {
    await expectReadOnly();
  });

  it('isolates Clinic A from Clinic B rows once enabled across every table', async () => {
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
      paymentRows: await q.unsafe('SELECT clinic_id FROM public.dk_billing_payments'),
      closeRows: await q.unsafe('SELECT clinic_id FROM public.dk_billing_day_closes'),
      insBPayment: await attempt(
        q,
        `INSERT INTO public.dk_billing_payments (clinic_id, invoice_id, method, amount_paise, received_by)
         VALUES ($1, $2, 'cash', 100, $3)`,
        [w.b.clinicId, invoiceB, w.a.ownerId],
      ),
      insBClose: await attempt(
        q,
        `INSERT INTO public.dk_billing_day_closes (
          clinic_id, business_date, opening_cash_paise, cash_received_paise, cash_refunded_paise,
          expected_cash_paise, counted_cash_paise, difference_paise, closed_by
        ) VALUES ($1, '2026-12-02', 0, 0, 0, 0, 0, 0, $2)`,
        [w.b.clinicId, w.a.ownerId],
      ),
      reopenB: await attempt(
        q,
        `UPDATE public.dk_billing_day_closes
            SET reopened_at = now(), reopened_by = $2, reopen_reason = 'hijack' WHERE clinic_id = $1`,
        [w.b.clinicId, w.a.ownerId],
      ),
      // Money rows are written once, even the clinic's own.
      updPayment: await attempt(q, `UPDATE public.dk_billing_payments SET amount_paise = 1`),
      delPayment: await attempt(q, `DELETE FROM public.dk_billing_payments`),
      updClose: await attempt(q, `UPDATE public.dk_billing_day_closes SET note = 'edited'`),
      delClose: await attempt(q, `DELETE FROM public.dk_billing_day_closes`),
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
      delBRefund: await attempt(q, `DELETE FROM public.dk_billing_refunds WHERE clinic_id = $1`, [
        w.b.clinicId,
      ]),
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
    expect(res.delBRefund.code).toBe('42501');
    for (const rows of [res.paymentRows, res.closeRows]) {
      expect(rows.map((r) => r.clinic_id)).toEqual([w.a.clinicId]);
    }
    expect(res.insBPayment.code).toBe('42501');
    expect(res.insBClose.code).toBe('42501');
    expect(res.reopenB).toMatchObject({ ok: true, count: 0 });
    for (const r of [res.updPayment, res.delPayment, res.updClose, res.delClose]) {
      expect(r.code).toBe('42501');
    }
    expect(res.moveInvToB.code).toBe('42501');
  });

  it('isolates cash paid out, and lets the app only cancel its own entries', async () => {
    const [t] = await owner`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'dk_billing_cash_outs'`;
    expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const cancel = `UPDATE public.dk_billing_cash_outs
        SET cancelled_at = now(), cancelled_by = $2, cancel_reason = 'x' WHERE clinic_id = $1`;
    const res = await asRole(app, asA(), async (q) => ({
      rows: await q.unsafe('SELECT clinic_id FROM public.dk_billing_cash_outs'),
      insB: await attempt(
        q,
        `INSERT INTO public.dk_billing_cash_outs (clinic_id, amount_paise, purpose, paid_by)
         VALUES ($1, 100, 'Hack', $2)`,
        [w.b.clinicId, w.a.ownerId],
      ),
      cancelB: await attempt(q, cancel, [w.b.clinicId, w.a.ownerId]),
      cancelA: await attempt(q, cancel, [w.a.clinicId, w.a.ownerId]),
      edit: await attempt(q, 'UPDATE public.dk_billing_cash_outs SET amount_paise = 1'),
      del: await attempt(q, 'DELETE FROM public.dk_billing_cash_outs'),
    }));
    expect(res.rows.map((r) => r.clinic_id)).toEqual([w.a.clinicId]);
    expect(res.insB.code).toBe('42501');
    expect(res.cancelB).toMatchObject({ ok: true, count: 0 });
    expect(res.cancelA).toMatchObject({ ok: true, count: 1 });
    expect(res.edit.code).toBe('42501');
    expect(res.del.code).toBe('42501');
  });

  it('closes for writing again when the billing dock is switched off', async () => {
    await s.control`UPDATE clinic_dock_overrides SET enabled = false WHERE clinic_id = ${w.a.clinicId} AND dock_id = ${DOCK}`;
    await refreshMirror(s, w.a.clinicId);
    await expectReadOnly();
  });
});
