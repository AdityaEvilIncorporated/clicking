import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildWorld, openStack } from '@clinic-os/db/testing';
import { afterAll, describe, expect, it } from 'vitest';

/*
 * T-097: migration 0002 on a database that already has bills. Everything runs in one transaction that
 * is rolled back: the 0002 objects are dropped, 0001-style bills are written, then the real 0002 file runs.
 */

const s = openStack();
const file = (name: string) =>
  readFile(fileURLToPath(new URL(`../db/migrations/${name}`, import.meta.url)), 'utf8');

afterAll(async () => {
  await s.end();
});

describe('billing 0002 carry-over', () => {
  it('turns each paid bill into one payment and changes no total', async () => {
    const { a } = await buildWorld(s);
    const initial = await file('0001_init.sql');
    const next = await file('0002_payments_day_close.sql');
    const ids = {
      cash: randomUUID(),
      upi: randomUUID(),
      due: randomUUID(),
      refunded: randomUUID(),
      free: randomUUID(),
    };
    const rollback = new Error('rollback');
    await s.patient
      .begin(async (q) => {
        await q`DROP TABLE dk_billing_cash_outs, dk_billing_day_closes, dk_billing_payments, dk_billing_refunds,
                           dk_billing_line_items, dk_billing_invoices CASCADE`;
        await q`DROP FUNCTION dk_billing_assert_day_open, dk_billing_assert_not_in_tally, dk_billing_check_payment, dk_billing_check_refund,
                              dk_billing_derive_invoice, dk_billing_refresh_invoice, dk_billing_check_reopen`;
        await q.unsafe(initial);

        const bill = (
          id: string,
          n: number,
          status: string,
          method: string | null,
          total: number,
          paid: number,
          refunded: number,
        ) => q`
          INSERT INTO dk_billing_invoices (
            id, clinic_id, patient_id, invoice_number, invoice_date, seq_number, status, payment_method,
            upi_reference, subtotal_paise, total_paise, paid_paise, refunded_paise, issued_by, issued_at, paid_at)
          VALUES (${id}, ${a.clinicId}, ${a.patientId}, ${`INV-${n}`}, '2026-12-20', ${n}, ${status}, ${method},
                  ${method === 'upi' ? 'UTR-9' : null}, ${total}, ${total}, ${paid}, ${refunded}, ${a.ownerId},
                  '2026-12-20T10:00:00+05:30', ${paid > 0 ? '2026-12-21T11:00:00+05:30' : null})`;
        await bill(ids.cash, 1, 'paid', 'cash', 50_000, 50_000, 0);
        await bill(ids.upi, 2, 'paid', 'upi', 11_850, 11_850, 0);
        await bill(ids.due, 3, 'due', null, 20_000, 0, 0);
        await bill(ids.refunded, 4, 'partially_refunded', 'card', 30_000, 30_000, 10_000);
        await bill(ids.free, 5, 'due', null, 0, 0, 0);
        await q`INSERT INTO dk_billing_refunds (clinic_id, invoice_id, amount_paise, method, reason, refunded_by)
                VALUES (${a.clinicId}, ${ids.refunded}, 10000, 'cash', 'Old refund', ${a.ownerId})`;
        // The UPI bill was settled by someone other than its issuer.
        await q`INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id)
                VALUES (${a.clinicId}, ${a.doctorId}, 'invoice.settled', 'invoice', ${ids.upi})`;

        const money = () => q`
          SELECT id, total_paise, paid_paise, refunded_paise, payment_method, upi_reference
            FROM dk_billing_invoices ORDER BY seq_number`;
        const before = [...(await money())];
        await q.unsafe(next);
        expect([...(await money())]).toEqual(before);

        const payments = await q`
          SELECT invoice_id, method, amount_paise, reference, received_by, received_on::text AS received_on
            FROM dk_billing_payments WHERE clinic_id = ${a.clinicId}`;
        const row = (id: string) => payments.find((p) => p.invoice_id === id);
        expect(payments).toHaveLength(3);
        expect(row(ids.cash)).toMatchObject({
          method: 'cash',
          amount_paise: 50_000,
          received_by: a.ownerId,
          received_on: '2026-12-21',
        });
        expect(row(ids.upi)).toMatchObject({
          method: 'upi',
          amount_paise: 11_850,
          reference: 'UTR-9',
          received_by: a.doctorId,
        });
        expect(row(ids.refunded)).toMatchObject({ method: 'card', amount_paise: 30_000 });

        // Touching a carried bill leaves its money and status as they were.
        await q`UPDATE dk_billing_invoices SET note = 'touched' WHERE clinic_id = ${a.clinicId}`;
        const status = await q`SELECT status FROM dk_billing_invoices ORDER BY seq_number`;
        expect(status.map((r) => r.status)).toEqual([
          'paid',
          'paid',
          'due',
          'partially_refunded',
          'paid', // the ₹0 bill: nothing to collect
        ]);
        expect([...(await money())]).toEqual(before);
        throw rollback;
      })
      .catch((err: unknown) => {
        if (err !== rollback) throw err;
      });
  });
});
