import {
  clinicSettings,
  samePayments,
  sql,
  type VisitPaymentPart,
  type VisitPayments,
} from '@clinic-os/dock-sdk/server';
import { manifest, settings } from '../manifest';
import { issueBill, lockBillNumbers } from './bills';
import { refusalCode } from './money';
import { calculateInvoiceTotals, todayIstDate, type InvoiceStatus } from './schemas';

/*
 * `payments.bill` (T-115): a fee taken at the front desk becomes a paid bill for the consultation.
 * Paid part in cash and part by UPI, it is still one bill, with two payments (T-120).
 * Only a bill with a consultation line is the visit's fee. Other bills of the visit are left alone.
 */

interface FeeBill {
  [key: string]: unknown;
  status: InvoiceStatus;
  payments: VisitPaymentPart[];
}

/** What came in on bill `i`, one entry per method. */
const paymentsByMethod = sql`
  (SELECT coalesce(json_agg(json_build_object('method', m.method, 'amountPaise', m.paise)), '[]')
     FROM (SELECT p.method, sum(p.amount_paise)::int AS paise
             FROM dk_billing_payments p
            WHERE p.clinic_id = i.clinic_id AND p.invoice_id = i.id
            GROUP BY p.method) m)`;

export const visitPayments: VisitPayments = {
  takesSplit: true,

  async record(tx, input) {
    const { clinicId, encounterId, amountPaise, payments } = input;
    const today = todayIstDate();
    // Two people, or the same request twice: the second one sees the first one's bill.
    await lockBillNumbers(tx, clinicId, today);
    const bills = await tx.execute<FeeBill>(sql`
      SELECT i.status, ${paymentsByMethod} AS payments
        FROM dk_billing_invoices i
       WHERE i.clinic_id = ${clinicId}::uuid
         AND i.encounter_id = ${encounterId}::uuid
         AND i.status <> 'refunded'
         AND EXISTS (SELECT 1 FROM dk_billing_line_items li
                      WHERE li.clinic_id = i.clinic_id AND li.invoice_id = i.id
                        AND li.category = 'consultation')
    `);
    const paid = bills.filter((b) => b.status === 'paid' || b.status === 'partially_refunded');
    if (paid.length > 0) {
      // A bill is corrected with a refund in Billing, never from the front desk.
      return {
        error: paid.some((b) => samePayments(b.payments, payments)) ? null : 'already_paid',
      };
    }
    if (payments.length === 0) return { error: null };
    // Staff already made the bill, maybe with more on it: the money goes on that bill, in Billing.
    if (bills.length > 0) return { error: 'bill_open' };
    if (amountPaise <= 0) return { error: 'no_amount' };
    if (payments.reduce((n, p) => n + p.amountPaise, 0) !== amountPaise) {
      return { error: 'payments_not_the_fee' };
    }

    const { invoice_prefix: invoicePrefix } = await clinicSettings(
      tx,
      clinicId,
      manifest.id,
      settings,
    );
    try {
      await tx.transaction((sp) =>
        issueBill(sp, {
          clinicId,
          userId: input.userId,
          patientId: input.patientId,
          encounterId,
          invoiceDate: today,
          invoicePrefix,
          clinicGstin: null,
          note: null,
          // The fee is what the patient paid, so no GST is added to it.
          totals: calculateInvoiceTotals([
            {
              category: 'consultation',
              description: 'Consultation',
              quantity: 1,
              unit_price_paise: amountPaise,
              gst_bps: 0,
            },
          ]),
          payments: payments.map((p) => ({ method: p.method, amount_paise: p.amountPaise })),
        }),
      );
    } catch (err) {
      const error = refusalCode(err);
      if (error) return { error };
      throw err;
    }
    return { error: null, meter: 'invoices_issued' };
  },

  async saved(tx, clinicId, encounterIds) {
    if (encounterIds.length === 0) return [];
    const rows = await tx.execute<{
      encounter_id: string;
      amount_paise: number;
      payments: VisitPaymentPart[];
    }>(sql`
      SELECT DISTINCT ON (i.encounter_id)
             i.encounter_id, i.paid_paise - i.refunded_paise AS amount_paise,
             ${paymentsByMethod} AS payments
        FROM dk_billing_invoices i
       WHERE i.clinic_id = ${clinicId}::uuid
         AND i.encounter_id IN (${sql.join(
           encounterIds.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
         AND i.status IN ('paid', 'partially_refunded')
         AND i.paid_paise > 0
         AND EXISTS (SELECT 1 FROM dk_billing_line_items li
                      WHERE li.clinic_id = i.clinic_id AND li.invoice_id = i.id
                        AND li.category = 'consultation')
       ORDER BY i.encounter_id, i.issued_at DESC
    `);
    return rows.map((r) => ({
      encounterId: r.encounter_id,
      amountPaise: r.amount_paise,
      payments: r.payments,
    }));
  },
};
