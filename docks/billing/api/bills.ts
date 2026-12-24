import type { Tx } from '@clinic-os/db/client';
import { sql } from '@clinic-os/dock-sdk/server';
import { recordPayments } from './money';
import {
  amountDuePaise,
  formatInvoiceNumber,
  type CalculatedInvoiceTotals,
  type InvoiceStatus,
  type LineItemCategory,
  type PaymentInput,
} from './schemas';

/* Writes one bill. Used by the Billing screen and by a fee taken at the front desk (T-115). */

export interface LineItemRow {
  [key: string]: unknown;
  id: string;
  invoice_id: string;
  category: LineItemCategory;
  description: string;
  quantity: number;
  unit_price_paise: number;
  gst_bps: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  line_total_paise: number;
  sort_order: number;
}

/** The bill's money after a write. The database works these out (0002, derive_invoice). */
export async function readBillMoney(tx: Tx, clinicId: string, invoiceId: string) {
  const [row] = await tx.execute<{
    status: InvoiceStatus;
    total_paise: number;
    paid_paise: number;
    refunded_paise: number;
    paid_at: string | null;
  }>(sql`
    SELECT status, total_paise, paid_paise, refunded_paise, paid_at::text AS paid_at
      FROM dk_billing_invoices
     WHERE clinic_id = ${clinicId}::uuid
       AND id = ${invoiceId}::uuid
  `);
  if (!row) throw new Error('failed_to_read_bill');
  return {
    ...row,
    due_paise: amountDuePaise(row),
    remaining_paid_paise: Math.max(0, row.paid_paise - row.refunded_paise),
  };
}

/** One new bill at a time per clinic and day, so numbers have no gaps or doubles. */
export async function lockBillNumbers(tx: Tx, clinicId: string, date: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${clinicId}:${date}`}, 0))`,
  );
}

export interface NewBill {
  clinicId: string;
  userId: string;
  patientId: string;
  encounterId: string | null;
  invoiceDate: string;
  invoicePrefix: string;
  clinicGstin: string | null;
  note: string | null;
  totals: CalculatedInvoiceTotals;
  payments: readonly PaymentInput[];
}

/** Writes the bill, its lines, its payments and the audit row. Call lockBillNumbers() first. */
export async function issueBill(tx: Tx, input: NewBill) {
  const { totals } = input;
  const [seqRow] = await tx.execute<{ next_seq: number }>(sql`
    SELECT coalesce(max(seq_number), 0)::int + 1 AS next_seq
      FROM dk_billing_invoices
     WHERE clinic_id = ${input.clinicId}::uuid
       AND invoice_date = ${input.invoiceDate}::date
  `);
  const seqNumber = seqRow?.next_seq ?? 1;
  const invoiceNumber = formatInvoiceNumber(input.invoicePrefix, input.invoiceDate, seqNumber);

  const [inserted] = await tx.execute<{
    id: string;
    invoice_number: string;
    invoice_date: string;
    seq_number: number;
    clinic_gstin: string | null;
    subtotal_paise: number;
    cgst_paise: number;
    sgst_paise: number;
    total_paise: number;
    note: string | null;
    issued_at: string;
  }>(sql`
    INSERT INTO dk_billing_invoices (
      clinic_id, encounter_id, patient_id, invoice_number, invoice_date, seq_number,
      clinic_gstin, subtotal_paise, cgst_paise, sgst_paise, total_paise, note, issued_by
    )
    VALUES (
      ${input.clinicId}::uuid,
      ${input.encounterId}::uuid,
      ${input.patientId}::uuid,
      ${invoiceNumber},
      ${input.invoiceDate}::date,
      ${seqNumber},
      ${input.clinicGstin},
      ${totals.subtotal_paise},
      ${totals.cgst_paise},
      ${totals.sgst_paise},
      ${totals.total_paise},
      ${input.note},
      ${input.userId}::uuid
    )
    RETURNING id, invoice_number, invoice_date::text AS invoice_date, seq_number,
              clinic_gstin, subtotal_paise, cgst_paise, sgst_paise, total_paise,
              note, issued_at::text AS issued_at
  `);

  if (!inserted) throw new Error('failed_to_insert_invoice');

  const lineItems: LineItemRow[] = [];
  for (const li of totals.line_items) {
    const [itemRow] = await tx.execute<LineItemRow>(sql`
      INSERT INTO dk_billing_line_items (
        clinic_id, invoice_id, category, description, quantity, unit_price_paise,
        gst_bps, taxable_paise, cgst_paise, sgst_paise, line_total_paise, sort_order
      )
      VALUES (
        ${input.clinicId}::uuid,
        ${inserted.id}::uuid,
        ${li.category},
        ${li.description},
        ${li.quantity},
        ${li.unit_price_paise},
        ${li.gst_bps},
        ${li.taxable_paise},
        ${li.cgst_paise},
        ${li.sgst_paise},
        ${li.line_total_paise},
        ${li.sort_order}
      )
      RETURNING id, invoice_id, category, description, quantity, unit_price_paise,
                gst_bps, taxable_paise, cgst_paise, sgst_paise, line_total_paise, sort_order
    `);
    if (itemRow) lineItems.push(itemRow);
  }

  const payments = await recordPayments(
    tx,
    {
      id: inserted.id,
      clinicId: input.clinicId,
      patientId: input.patientId,
      encounterId: input.encounterId,
    },
    input.payments,
    input.userId,
  );
  const bill = await readBillMoney(tx, input.clinicId, inserted.id);

  await tx.execute(sql`
    INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
    VALUES (
      ${input.clinicId}::uuid,
      ${input.userId}::uuid,
      'invoice.issued',
      'invoice',
      ${inserted.id}::uuid,
      ${JSON.stringify({
        invoice_number: inserted.invoice_number,
        status: bill.status,
        total_paise: totals.total_paise,
        paid_paise: bill.paid_paise,
        cgst_paise: totals.cgst_paise,
        sgst_paise: totals.sgst_paise,
        item_count: totals.line_items.length,
      })}::text::jsonb
    )
  `);

  return { inserted, lineItems, payments, bill };
}
