import type { Tx } from '@clinic-os/db/client';
import {
  clinicSettings,
  samePayments,
  sql,
  type VisitPaymentPart,
  type VisitPayments,
} from '@clinic-os/dock-sdk/server';
import { effectiveDefaultGstBps, manifest, settings } from '../manifest';
import { issueBill, lockBillNumbers, payBill, writeOffBill } from './bills';
import { refusalCode } from './money';
import { amountDuePaise, calculateFeeWithGst, todayIstDate, type InvoiceStatus } from './schemas';

/*
 * `payments.bill` (T-115): the fee of a check-in is a bill for the consultation from the start, paid,
 * part paid or due (T-142). Paid part in cash and part by UPI, it is still one bill (T-120).
 * Only a bill with a consultation line is the visit's fee. Other bills of the visit are left alone.
 */

interface FeeBill {
  [key: string]: unknown;
  id: string;
  patient_id: string;
  invoice_number: string;
  status: InvoiceStatus;
  total_paise: number;
  paid_paise: number;
  payments: VisitPaymentPart[];
  /** Nothing but the consultation is on it. */
  fee_only: boolean;
}

/** What came in on bill `i`, one entry per method. */
const paymentsByMethod = sql`
  (SELECT coalesce(json_agg(json_build_object('method', m.method, 'amountPaise', m.paise)), '[]')
     FROM (SELECT p.method, sum(p.amount_paise)::int AS paise
             FROM dk_billing_payments p
            WHERE p.clinic_id = i.clinic_id AND p.invoice_id = i.id
            GROUP BY p.method) m)`;

/** Bill `i` has a line that is, or is not, the consultation. */
const hasLine = (is: 'consultation' | 'something else') => sql`
  EXISTS (SELECT 1 FROM dk_billing_line_items li
           WHERE li.clinic_id = i.clinic_id AND li.invoice_id = i.id
             AND (li.category = 'consultation') = ${is === 'consultation'})`;

/** The bills for the visit's consultation, locked. */
async function lockFeeBills(tx: Tx, clinicId: string, encounterId: string): Promise<FeeBill[]> {
  // Locked first, then read: a payment that was on its way is then counted.
  await tx.execute(sql`
    SELECT id FROM dk_billing_invoices
     WHERE clinic_id = ${clinicId}::uuid AND encounter_id = ${encounterId}::uuid
     ORDER BY id FOR UPDATE
  `);
  return tx.execute<FeeBill>(sql`
    SELECT i.id, i.patient_id, i.invoice_number, i.status, i.total_paise, i.paid_paise,
           ${paymentsByMethod} AS payments, NOT ${hasLine('something else')} AS fee_only
      FROM dk_billing_invoices i
     WHERE i.clinic_id = ${clinicId}::uuid
       AND i.encounter_id = ${encounterId}::uuid
       AND ${hasLine('consultation')}
  `);
}

const isOpen = (bill: FeeBill) => bill.status === 'due' || bill.status === 'part_paid';

type Payments = Parameters<VisitPayments['record']>[1]['payments'];
const sumOf = (payments: Payments) => payments.reduce((n, p) => n + p.amountPaise, 0);
const asInput = (payments: Payments) =>
  payments.map((p) => ({ method: p.method, amount_paise: p.amountPaise }));

/** Money for a visit whose bill is waiting for it. Staff settle any bill but a plain fee in Billing. */
async function payOpenBill(
  tx: Tx,
  bill: FeeBill,
  input: Parameters<VisitPayments['record']>[1],
  expectedTotalPaise: number,
): Promise<string | null> {
  if (
    !bill.fee_only ||
    (bill.total_paise !== expectedTotalPaise && bill.total_paise !== input.amountPaise)
  ) {
    return 'bill_open';
  }
  const duePaise = bill.total_paise - bill.paid_paise;
  let payments = input.payments;
  const [only, second] = payments;
  // "Paid in cash" on a fee that is part paid means the rest of it.
  if (
    only &&
    !second &&
    (only.amountPaise === input.amountPaise || only.amountPaise === expectedTotalPaise)
  ) {
    payments = [{ method: only.method, amountPaise: duePaise }];
  }
  if (sumOf(payments) > duePaise) return 'bill_open';
  await payBill(
    tx,
    {
      id: bill.id,
      clinicId: input.clinicId,
      patientId: bill.patient_id,
      encounterId: input.encounterId,
      invoiceNumber: bill.invoice_number,
    },
    asInput(payments),
    input.userId,
  );
  return null;
}

export const visitPayments: VisitPayments = {
  takesSplit: true,

  async gstConfig(tx, clinicId) {
    const cfg = await clinicSettings(tx, clinicId, manifest.id, settings);
    // Without a GST number the clinic may not charge GST, so the front desk isn't offered it.
    if (!cfg.clinic_gstin) return null;
    return {
      enabled: cfg.gst_enabled,
      defaultGstBps: effectiveDefaultGstBps(cfg),
      gstMode: cfg.gst_mode,
      clinicGstin: cfg.clinic_gstin,
    };
  },

  async record(tx, input) {
    const { clinicId, encounterId, amountPaise, payments } = input;
    const today = todayIstDate();
    // Two people, or the same request twice: the second one sees the first one's bill.
    await lockBillNumbers(tx, clinicId, today);
    const bills = await lockFeeBills(tx, clinicId, encounterId);
    const paid = bills.filter((b) => b.status === 'paid' || b.status === 'partially_refunded');
    if (paid.length > 0) {
      // A bill is corrected with a refund in Billing, never from the front desk.
      return {
        error: paid.some((b) => samePayments(b.payments, payments)) ? null : 'already_paid',
      };
    }
    // Still due. Any bill there is says so already, or was refunded or written off on purpose.
    if (payments.length === 0 && (bills.length > 0 || amountPaise <= 0)) return { error: null };
    if (amountPaise <= 0) return { error: 'no_amount' };

    const cfg = await clinicSettings(tx, clinicId, manifest.id, settings);
    const useGst = cfg.clinic_gstin !== '' && (input.applyGst ?? cfg.gst_enabled);
    const gstBps = useGst ? (input.gstBps ?? effectiveDefaultGstBps(cfg)) : 0;
    let totals: ReturnType<typeof calculateFeeWithGst>;
    try {
      totals = calculateFeeWithGst(amountPaise, gstBps, cfg.gst_mode);
    } catch {
      return { error: 'payments_not_the_fee' };
    }
    const open = bills.filter(isOpen);
    const maxAllowed = open[0]?.total_paise ?? totals.total_paise;
    if (sumOf(payments) > maxAllowed) return { error: 'payments_not_the_fee' };

    let created:
      | {
          id: string;
          invoice_number: string;
          subtotal_paise: number;
          cgst_paise: number;
          sgst_paise: number;
          total_paise: number;
        }
      | undefined;
    try {
      if (open[0]) {
        const [bill, another] = open;
        // Two bills for one visit are from before 0005 refused that.
        if (another) return { error: 'bill_open' };
        const err = await tx.transaction((sp) => payOpenBill(sp, bill, input, totals.total_paise));
        return { error: err };
      }
      const res = await tx.transaction((sp) =>
        issueBill(sp, {
          clinicId,
          userId: input.userId,
          patientId: input.patientId,
          encounterId,
          invoiceDate: today,
          invoicePrefix: cfg.invoice_prefix,
          clinicGstin: gstBps > 0 ? cfg.clinic_gstin : null,
          note: null,
          totals,
          payments: asInput(payments),
        }),
      );
      created = res.inserted;
    } catch (err) {
      const error = refusalCode(err);
      if (error) return { error };
      throw err;
    }
    return {
      error: null,
      meter: 'invoices_issued',
      invoiceId: created.id,
      invoiceNumber: created.invoice_number,
      subtotalPaise: created.subtotal_paise,
      gstPaise: created.cgst_paise + created.sgst_paise,
      totalPaise: created.total_paise,
    };
  },

  async release(tx, { clinicId, encounterId, userId, reason }) {
    for (const bill of await lockFeeBills(tx, clinicId, encounterId)) {
      if (!isOpen(bill) || !bill.fee_only) continue;
      await writeOffBill(
        tx,
        {
          id: bill.id,
          clinicId,
          invoiceNumber: bill.invoice_number,
          duePaise: bill.total_paise - bill.paid_paise,
        },
        reason,
        userId,
      );
    }
  },

  async saved(tx, clinicId, encounterIds) {
    if (encounterIds.length === 0) return [];
    const rows = await tx.execute<{
      id: string;
      invoice_number: string;
      encounter_id: string;
      status: InvoiceStatus;
      subtotal_paise: number;
      cgst_paise: number;
      sgst_paise: number;
      total_paise: number;
      paid_paise: number;
      refunded_paise: number;
      payments: VisitPaymentPart[];
    }>(sql`
      SELECT DISTINCT ON (i.encounter_id)
             i.id, i.invoice_number, i.encounter_id, i.status,
             i.subtotal_paise, i.cgst_paise, i.sgst_paise,
             i.total_paise, i.paid_paise, i.refunded_paise,
             ${paymentsByMethod} AS payments
        FROM dk_billing_invoices i
       WHERE i.clinic_id = ${clinicId}::uuid
         AND i.encounter_id IN (${sql.join(
           encounterIds.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
         AND i.status <> 'refunded'
         AND i.total_paise > 0
         AND ${hasLine('consultation')}
       -- Only bills from before 0005 can be two: then what was paid says more than what is due.
       ORDER BY i.encounter_id, (i.status IN ('paid', 'partially_refunded')) DESC, i.issued_at DESC
    `);
    return rows.map((r) => ({
      encounterId: r.encounter_id,
      amountPaise: r.paid_paise - r.refunded_paise,
      payments: r.payments,
      duePaise: amountDuePaise(r),
      invoiceId: r.id,
      invoiceNumber: r.invoice_number,
      subtotalPaise: r.subtotal_paise,
      gstPaise: r.cgst_paise + r.sgst_paise,
      totalPaise: r.total_paise,
    }));
  },
};
