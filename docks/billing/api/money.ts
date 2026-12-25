import type { Tx } from '@clinic-os/db/client';
import { publish, sql } from '@clinic-os/dock-sdk/server';
import type { PaymentInput, PaymentMethod } from './schemas';

/*
 * Money writes. The rules are in db/migrations/0002: the database refuses a payment above the bill,
 * a refund above what was paid, anything on a closed day, and a visit already paid in the fee tally.
 * This file writes the rows and turns those refusals into API error codes.
 */

const REFUSALS: Record<string, string> = {
  dk_billing_day_open: 'day_closed',
  dk_billing_day_closes_active_idx: 'day_closed',
  dk_billing_paid_within_bill: 'payment_exceeds_due',
  dk_billing_bill_not_refunded: 'bill_refunded',
  dk_billing_bill_not_written_off: 'bill_written_off',
  dk_billing_one_bill_per_visit: 'visit_already_billed',
  dk_billing_something_due: 'already_settled',
  dk_billing_write_off_by_owner: 'role_not_allowed',
  dk_billing_refund_within_paid: 'refund_exceeds_paid',
  dk_billing_visit_not_in_tally: 'visit_paid_in_fee_tally',
  dk_billing_cash_out_not_cancelled: 'already_cancelled',
};

/** The API error code for a refusal by one of the money rules, or null for any other error. */
export function refusalCode(err: unknown): string | null {
  for (let e = err; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    const name = (e as { constraint_name?: unknown }).constraint_name;
    if (typeof name === 'string' && REFUSALS[name]) return REFUSALS[name];
  }
  return null;
}

/** Runs a money write and returns the refusal code instead of throwing it. Nothing is written then. */
export async function orRefusal<T extends { error: string | null }>(
  run: Promise<T>,
): Promise<T | { error: string }> {
  try {
    return await run;
  } catch (err) {
    const error = refusalCode(err);
    if (error) return { error };
    throw err;
  }
}

export interface PaymentRow {
  [key: string]: unknown;
  id: string;
  invoice_id: string;
  method: PaymentMethod;
  amount_paise: number;
  cash_tendered_paise: number | null;
  reference: string | null;
  received_by: string;
  received_at: string;
  received_on: string;
}

/**
 * Records payments on one bill and publishes one `invoice.paid` per payment, with that payment's
 * own amount and method. The bill's paid amount and status follow by trigger.
 */
export async function recordPayments(
  tx: Tx,
  bill: { id: string; clinicId: string; patientId: string; encounterId: string | null },
  payments: readonly PaymentInput[],
  userId: string,
): Promise<PaymentRow[]> {
  const rows: PaymentRow[] = [];
  for (const p of payments) {
    const [row] = await tx.execute<PaymentRow>(sql`
      INSERT INTO dk_billing_payments (
        clinic_id, invoice_id, method, amount_paise, cash_tendered_paise, reference, received_by
      )
      VALUES (
        ${bill.clinicId}::uuid,
        ${bill.id}::uuid,
        ${p.method},
        ${p.amount_paise},
        ${p.cash_tendered_paise ?? null},
        ${p.reference ?? null},
        ${userId}::uuid
      )
      RETURNING id, invoice_id, method, amount_paise, cash_tendered_paise, reference, received_by,
                received_at::text AS received_at, received_on::text AS received_on
    `);
    if (!row) throw new Error('failed_to_insert_payment');
    rows.push(row);
    await publish(tx, {
      clinic_id: bill.clinicId,
      type: 'invoice.paid',
      version: 1,
      idempotency_key: `billing:${bill.id}:payment:${row.id}`,
      payload: {
        invoice_id: bill.id,
        patient_id: bill.patientId,
        encounter_id: bill.encounterId,
        amount_paise: row.amount_paise,
        currency: 'INR',
        method: row.method,
      },
    });
  }
  return rows;
}
