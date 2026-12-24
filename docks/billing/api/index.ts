import type { Tx } from '@clinic-os/db/client';
import {
  checkMeter,
  clinicTx,
  defineDockApi,
  requireRole,
  sql,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import { manifest, settings, type BillingSettings } from '../manifest';
import { orRefusal, recordPayments, type PaymentRow } from './money';
import {
  AddPaymentsInputSchema,
  amountDuePaise,
  buildUpiUri,
  calculateDayTotals,
  calculateInvoiceTotals,
  CreateInvoiceInputSchema,
  DateParamSchema,
  DayCloseInputSchema,
  DayReopenInputSchema,
  formatInvoiceNumber,
  RefundInvoiceInputSchema,
  todayIstDate,
  UuidParamSchema,
  type InvoiceStatus,
  type LineItemCategory,
  type PaymentMethod,
} from './schemas';

export interface BillingApiOptions {
  settings?: Partial<BillingSettings>;
  clinicName?: string;
}

interface InvoiceRow {
  [key: string]: unknown;
  id: string;
  clinic_id: string;
  encounter_id: string | null;
  patient_id: string;
  patient_name: string;
  patient_phone: string;
  token_number: number | null;
  invoice_number: string;
  invoice_date: string;
  seq_number: number;
  status: InvoiceStatus;
  clinic_gstin: string | null;
  subtotal_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  total_paise: number;
  paid_paise: number;
  refunded_paise: number;
  note: string | null;
  issued_at: string;
  paid_at: string | null;
}

interface LineItemRow {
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

interface RefundRow {
  [key: string]: unknown;
  id: string;
  invoice_id: string;
  amount_paise: number;
  method: PaymentMethod;
  reason: string;
  reference: string | null;
  refunded_at: string;
  refunded_on: string;
}

/** A payment or refund with the bill it belongs to, for the day's money list. */
interface BillRef {
  invoice_number: string;
  invoice_date: string;
  patient_name: string;
}

interface DayCloseRow {
  [key: string]: unknown;
  id: string;
  business_date: string;
  opening_cash_paise: number;
  cash_received_paise: string;
  cash_refunded_paise: string;
  expected_cash_paise: string;
  counted_cash_paise: number;
  difference_paise: string;
  note: string | null;
  closed_at: string;
}

/** bigint columns arrive as strings. */
const dayCloseDto = (row: DayCloseRow) => ({
  ...row,
  cash_received_paise: Number(row.cash_received_paise),
  cash_refunded_paise: Number(row.cash_refunded_paise),
  expected_cash_paise: Number(row.expected_cash_paise),
  difference_paise: Number(row.difference_paise),
});

const DAY_CLOSE_COLUMNS = sql`
  id, business_date::text AS business_date, opening_cash_paise, cash_received_paise,
  cash_refunded_paise, expected_cash_paise, counted_cash_paise, difference_paise, note,
  closed_at::text AS closed_at`;

interface InvoiceLockRow {
  [key: string]: unknown;
  id: string;
  encounter_id: string | null;
  patient_id: string;
  invoice_number: string;
  status: InvoiceStatus;
  total_paise: number;
  paid_paise: number;
  refunded_paise: number;
}

/** Locks the bill, so two people settling it at once go one after the other. */
async function lockBill(
  tx: Tx,
  clinicId: string,
  invoiceId: string,
): Promise<InvoiceLockRow | undefined> {
  const [row] = await tx.execute<InvoiceLockRow>(sql`
    SELECT id, encounter_id, patient_id, invoice_number, status,
           total_paise, paid_paise, refunded_paise
      FROM dk_billing_invoices
     WHERE clinic_id = ${clinicId}::uuid
       AND id = ${invoiceId}::uuid
     FOR UPDATE
  `);
  return row;
}

/** The bill's money after a write. The database works these out (0002, derive_invoice). */
async function readBillMoney(tx: Tx, clinicId: string, invoiceId: string) {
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

/** Same key as dk_billing_assert_day_open() in 0002, exclusive. */
async function lockDay(tx: Tx, clinicId: string, date: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`billing-day:${clinicId}:${date}`}, 0))`,
  );
}

export function createBillingApi(options: BillingApiOptions = {}) {
  const cfg = settings.parse(options.settings ?? {});
  const defaultClinicName = options.clinicName ?? 'Clinic OS';

  /** A UPI link for what is still due. None once nothing is due, so nobody pays twice. */
  const upiUriFor = (invoiceNumber: string, duePaise: number): string | null =>
    cfg.upi_vpa && duePaise > 0
      ? buildUpiUri({
          vpa: cfg.upi_vpa,
          payeeName: cfg.upi_payee_name || defaultClinicName,
          amountPaise: duePaise,
          transactionNote: `Invoice ${invoiceNumber}`,
          transactionRef: invoiceNumber,
        })
      : null;

  return defineDockApi(manifest, (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    r.get('/patients', requireRole('owner', 'receptionist', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const q = (c.req.query('q') ?? '').trim();
      const patients = await clinicTx(c, (tx) => {
        if (q.length > 0) {
          const pattern = `%${q.slice(0, 80)}%`;
          return tx.execute<{ id: string; full_name: string; phone: string }>(sql`
              SELECT id, full_name, phone
                FROM patients
               WHERE clinic_id = ${ctx.clinicId}::uuid
                 AND (full_name ILIKE ${pattern} OR phone ILIKE ${pattern})
               ORDER BY created_at DESC
               LIMIT 50
            `);
        }
        return tx.execute<{ id: string; full_name: string; phone: string }>(sql`
            SELECT id, full_name, phone
              FROM patients
             WHERE clinic_id = ${ctx.clinicId}::uuid
             ORDER BY created_at DESC
             LIMIT 50
          `);
      });

      return c.json({ ok: true, patients });
    });

    r.get('/summary', requireRole('owner', 'receptionist', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const rawDate = c.req.query('date');
      const parsedDate = rawDate ? DateParamSchema.safeParse(rawDate) : null;
      if (parsedDate && !parsedDate.success) {
        return c.json({ error: 'invalid_date' }, 400);
      }
      const targetDate = parsedDate ? parsedDate.data : todayIstDate();

      const data = await clinicTx(c, async (tx) => {
        const invoiceRows = await tx.execute<InvoiceRow>(sql`
            SELECT i.id,
                   i.clinic_id,
                   i.encounter_id,
                   i.patient_id,
                   p.full_name AS patient_name,
                   p.phone AS patient_phone,
                   e.token_number,
                   i.invoice_number,
                   i.invoice_date::text AS invoice_date,
                   i.seq_number,
                   i.status,
                   i.clinic_gstin,
                   i.subtotal_paise,
                   i.cgst_paise,
                   i.sgst_paise,
                   i.total_paise,
                   i.paid_paise,
                   i.refunded_paise,
                   i.note,
                   i.issued_at::text AS issued_at,
                   i.paid_at::text AS paid_at
              FROM dk_billing_invoices i
              JOIN patients p
                ON p.clinic_id = i.clinic_id
               AND p.id = i.patient_id
              LEFT JOIN encounters e
                ON e.clinic_id = i.clinic_id
               AND e.id = i.encounter_id
             WHERE i.clinic_id = ${ctx.clinicId}::uuid
               AND i.invoice_date = ${targetDate}::date
             ORDER BY i.seq_number DESC
          `);

        const lineRows =
          invoiceRows.length > 0
            ? await tx.execute<LineItemRow>(sql`
                  SELECT li.id,
                         li.invoice_id,
                         li.category,
                         li.description,
                         li.quantity,
                         li.unit_price_paise,
                         li.gst_bps,
                         li.taxable_paise,
                         li.cgst_paise,
                         li.sgst_paise,
                         li.line_total_paise,
                         li.sort_order
                    FROM dk_billing_line_items li
                    JOIN dk_billing_invoices i
                      ON i.clinic_id = li.clinic_id
                     AND i.id = li.invoice_id
                   WHERE li.clinic_id = ${ctx.clinicId}::uuid
                     AND i.invoice_date = ${targetDate}::date
                   ORDER BY li.sort_order ASC, li.created_at ASC
                `)
            : [];

        // Rows of the bills dated this day (whenever paid), plus everything that moved this day.
        const paymentRows = await tx.execute<PaymentRow & BillRef>(sql`
            SELECT pm.id,
                   pm.invoice_id,
                   pm.method,
                   pm.amount_paise,
                   pm.cash_tendered_paise,
                   pm.reference,
                   pm.received_by,
                   pm.received_at::text AS received_at,
                   pm.received_on::text AS received_on,
                   i.invoice_number,
                   i.invoice_date::text AS invoice_date,
                   p.full_name AS patient_name
              FROM dk_billing_payments pm
              JOIN dk_billing_invoices i
                ON i.clinic_id = pm.clinic_id
               AND i.id = pm.invoice_id
              JOIN patients p
                ON p.clinic_id = i.clinic_id
               AND p.id = i.patient_id
             WHERE pm.clinic_id = ${ctx.clinicId}::uuid
               AND (i.invoice_date = ${targetDate}::date OR pm.received_on = ${targetDate}::date)
             ORDER BY pm.received_at ASC
          `);

        const refundRows = await tx.execute<RefundRow & BillRef>(sql`
            SELECT rf.id,
                   rf.invoice_id,
                   rf.amount_paise,
                   rf.method,
                   rf.reason,
                   rf.reference,
                   rf.refunded_at::text AS refunded_at,
                   rf.refunded_on::text AS refunded_on,
                   i.invoice_number,
                   i.invoice_date::text AS invoice_date,
                   p.full_name AS patient_name
              FROM dk_billing_refunds rf
              JOIN dk_billing_invoices i
                ON i.clinic_id = rf.clinic_id
               AND i.id = rf.invoice_id
              JOIN patients p
                ON p.clinic_id = i.clinic_id
               AND p.id = i.patient_id
             WHERE rf.clinic_id = ${ctx.clinicId}::uuid
               AND (i.invoice_date = ${targetDate}::date OR rf.refunded_on = ${targetDate}::date)
             ORDER BY rf.refunded_at DESC
          `);

        const [closeRow] = await tx.execute<DayCloseRow>(sql`
            SELECT ${DAY_CLOSE_COLUMNS}
              FROM dk_billing_day_closes
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND business_date = ${targetDate}::date
               AND reopened_at IS NULL
          `);

        return { invoiceRows, lineRows, paymentRows, refundRows, closeRow };
      });

      const linesByInvoice = new Map<string, LineItemRow[]>();
      for (const li of data.lineRows) {
        const bucket = linesByInvoice.get(li.invoice_id) ?? [];
        bucket.push(li);
        linesByInvoice.set(li.invoice_id, bucket);
      }

      const refundsByInvoice = new Map<string, RefundRow[]>();
      for (const rf of data.refundRows) {
        const bucket = refundsByInvoice.get(rf.invoice_id) ?? [];
        bucket.push(rf);
        refundsByInvoice.set(rf.invoice_id, bucket);
      }

      const paymentsByInvoice = new Map<string, PaymentRow[]>();
      for (const pm of data.paymentRows) {
        const bucket = paymentsByInvoice.get(pm.invoice_id) ?? [];
        bucket.push(pm);
        paymentsByInvoice.set(pm.invoice_id, bucket);
      }

      const dayPayments = data.paymentRows.filter((pm) => pm.received_on === targetDate);
      const dayRefunds = data.refundRows.filter((rf) => rf.refunded_on === targetDate);

      let outstandingPaise = 0;
      const invoices = data.invoiceRows.map((inv) => {
        const duePaise = amountDuePaise(inv);
        outstandingPaise += duePaise;
        return {
          ...inv,
          due_paise: duePaise,
          remaining_paid_paise: Math.max(0, inv.paid_paise - inv.refunded_paise),
          upi_uri: upiUriFor(inv.invoice_number, duePaise),
          line_items: linesByInvoice.get(inv.id) ?? [],
          payments: paymentsByInvoice.get(inv.id) ?? [],
          refunds: refundsByInvoice.get(inv.id) ?? [],
        };
      });

      return c.json({
        ok: true,
        date: targetDate,
        clinic_name: defaultClinicName,
        config: cfg,
        // Money by the day it moved, not by the day the bill was made.
        totals: calculateDayTotals(dayPayments, dayRefunds),
        outstanding_paise: outstandingPaise,
        day_payments: dayPayments,
        day_refunds: dayRefunds,
        day_close: data.closeRow ? dayCloseDto(data.closeRow) : null,
        can_reopen_day: c.get('role') === 'owner',
        invoices,
      });
    });

    r.post(
      '/invoices',
      requireRole('owner', 'receptionist', 'doctor'),
      checkMeter(manifest, 'invoices_issued'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

        const body = CreateInvoiceInputSchema.safeParse(await c.req.json().catch(() => null));
        if (!body.success) {
          return c.json({ error: 'invalid_body' }, 400);
        }

        const input = body.data;
        const invoiceDate = input.invoice_date ?? todayIstDate();
        let totals: ReturnType<typeof calculateInvoiceTotals>;
        try {
          totals = calculateInvoiceTotals(input.line_items);
        } catch {
          return c.json({ error: 'amount_overflow' }, 400);
        }
        const clinicGstin =
          input.clinic_gstin !== undefined
            ? input.clinic_gstin
            : cfg.clinic_gstin
              ? cfg.clinic_gstin
              : null;

        const run = clinicTx(c, async (tx) => {
          const [patient] = await tx.execute<{ id: string; full_name: string; phone: string }>(sql`
            SELECT id, full_name, phone
              FROM patients
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${input.patient_id}::uuid
             LIMIT 1
          `);
          if (!patient) return { error: 'patient_not_found' as const };

          let encounterId = input.encounter_id ?? null;
          if (input.encounter_id) {
            const [enc] = await tx.execute<{ id: string }>(sql`
              SELECT id
                FROM encounters
               WHERE clinic_id = ${ctx.clinicId}::uuid
                 AND id = ${input.encounter_id}::uuid
               LIMIT 1
            `);
            if (!enc) return { error: 'encounter_not_found' as const };
          } else if (input.encounter_id === undefined) {
            // Link the visit, so the same fee can't be taken here and in the fee tally (README).
            // With several visits that day, the one the fee tally was paid for comes first.
            const [visit] = await tx.execute<{ id: string }>(sql`
              SELECT e.id
                FROM encounters e
               WHERE e.clinic_id = ${ctx.clinicId}::uuid
                 AND e.patient_id = ${input.patient_id}::uuid
                 AND e.status <> 'cancelled'
                 AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date = ${invoiceDate}::date
               ORDER BY EXISTS (
                          SELECT 1 FROM event_outbox o
                           WHERE o.clinic_id = e.clinic_id
                             AND o.type = 'invoice.paid'
                             AND o.idempotency_key LIKE 'fee-tally:%'
                             AND o.payload ->> 'encounter_id' = e.id::text
                        ) DESC, e.created_at DESC
               LIMIT 1
            `);
            encounterId = visit?.id ?? null;
          }

          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${ctx.clinicId}:${invoiceDate}`}, 0))`,
          );

          const [seqRow] = await tx.execute<{ next_seq: number }>(sql`
            SELECT coalesce(max(seq_number), 0)::int + 1 AS next_seq
              FROM dk_billing_invoices
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND invoice_date = ${invoiceDate}::date
          `);
          const seqNumber = seqRow?.next_seq ?? 1;
          const invoiceNumber = formatInvoiceNumber(cfg.invoice_prefix, invoiceDate, seqNumber);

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
              ${ctx.clinicId}::uuid,
              ${encounterId}::uuid,
              ${input.patient_id}::uuid,
              ${invoiceNumber},
              ${invoiceDate}::date,
              ${seqNumber},
              ${clinicGstin},
              ${totals.subtotal_paise},
              ${totals.cgst_paise},
              ${totals.sgst_paise},
              ${totals.total_paise},
              ${input.note ?? null},
              ${ctx.userId}::uuid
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
                ${ctx.clinicId}::uuid,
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
              clinicId: ctx.clinicId,
              patientId: input.patient_id,
              encounterId,
            },
            input.payments,
            ctx.userId,
          );
          const bill = await readBillMoney(tx, ctx.clinicId, inserted.id);

          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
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

          return {
            error: null,
            invoice: {
              ...inserted,
              ...bill,
              clinic_id: ctx.clinicId,
              encounter_id: encounterId,
              patient_id: patient.id,
              patient_name: patient.full_name,
              patient_phone: patient.phone,
              line_items: lineItems,
              payments,
              refunds: [] as RefundRow[],
            },
          };
        });

        const outcome = await orRefusal(run);
        if ('invoice' in outcome) return c.json({ ok: true, invoice: outcome.invoice }, 201);
        const notFound =
          outcome.error === 'patient_not_found' || outcome.error === 'encounter_not_found';
        return c.json({ error: outcome.error }, notFound ? 404 : 409);
      },
    );

    r.post('/invoices/:id/payments', requireRole('owner', 'receptionist', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const idCheck = UuidParamSchema.safeParse(c.req.param('id'));
      if (!idCheck.success) return c.json({ error: 'invalid_invoice_id' }, 400);

      const body = AddPaymentsInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);

      const invoiceId = idCheck.data;
      const run = clinicTx(c, async (tx) => {
        const locked = await lockBill(tx, ctx.clinicId, invoiceId);
        if (!locked) return { error: 'invoice_not_found' };
        const duePaise = amountDuePaise(locked);
        if (duePaise === 0) return { error: 'already_settled' };
        // Someone else took money after this screen was loaded, or the button was pressed twice.
        if (duePaise !== body.data.expected_due_paise) {
          return { error: 'due_changed', due_paise: duePaise };
        }

        const payments = await recordPayments(
          tx,
          {
            id: locked.id,
            clinicId: ctx.clinicId,
            patientId: locked.patient_id,
            encounterId: locked.encounter_id,
          },
          body.data.payments,
          ctx.userId,
        );
        const bill = await readBillMoney(tx, ctx.clinicId, invoiceId);

        await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'invoice.payment_recorded',
              'invoice',
              ${invoiceId}::uuid,
              ${JSON.stringify({
                invoice_number: locked.invoice_number,
                payments: payments.map((p) => ({ method: p.method, amount_paise: p.amount_paise })),
                status: bill.status,
                due_paise: bill.due_paise,
              })}::text::jsonb
            )
          `);

        return {
          error: null,
          payments,
          invoice: { id: invoiceId, invoice_number: locked.invoice_number, ...bill },
        };
      });

      const outcome = await orRefusal(run);
      if ('invoice' in outcome) {
        return c.json({ ok: true, invoice: outcome.invoice, payments: outcome.payments }, 201);
      }
      return c.json(outcome, outcome.error === 'invoice_not_found' ? 404 : 409);
    });

    r.post('/invoices/:id/refund', requireRole('owner', 'receptionist'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      if (!cfg.allow_refunds) {
        return c.json({ error: 'refunds_disabled' }, 403);
      }

      const idCheck = UuidParamSchema.safeParse(c.req.param('id'));
      if (!idCheck.success) return c.json({ error: 'invalid_invoice_id' }, 400);

      const body = RefundInvoiceInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);

      const invoiceId = idCheck.data;

      const run = clinicTx(c, async (tx) => {
        const locked = await lockBill(tx, ctx.clinicId, invoiceId);
        if (!locked) return { error: 'invoice_not_found' };
        const remainingPaidPaise = Math.max(0, locked.paid_paise - locked.refunded_paise);
        if (body.data.amount_paise > remainingPaidPaise) {
          return { error: 'refund_exceeds_paid', remaining_paid_paise: remainingPaidPaise };
        }

        const [refund] = await tx.execute<RefundRow>(sql`
            INSERT INTO dk_billing_refunds (
              clinic_id, invoice_id, amount_paise, method, reason, reference, refunded_by
            )
            VALUES (
              ${ctx.clinicId}::uuid,
              ${invoiceId}::uuid,
              ${body.data.amount_paise},
              ${body.data.method},
              ${body.data.reason},
              ${body.data.reference ?? null},
              ${ctx.userId}::uuid
            )
            RETURNING id, invoice_id, amount_paise, method, reason, reference,
                      refunded_at::text AS refunded_at, refunded_on::text AS refunded_on
          `);
        if (!refund) throw new Error('failed_to_insert_refund');
        const bill = await readBillMoney(tx, ctx.clinicId, invoiceId);

        await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'invoice.refunded',
              'invoice',
              ${invoiceId}::uuid,
              ${JSON.stringify({
                invoice_number: locked.invoice_number,
                refund_amount_paise: body.data.amount_paise,
                total_refunded_paise: bill.refunded_paise,
                method: body.data.method,
                status: bill.status,
              })}::text::jsonb
            )
          `);

        return {
          error: null,
          refund,
          invoice: { id: invoiceId, invoice_number: locked.invoice_number, ...bill },
        };
      });

      const outcome = await orRefusal(run);
      if ('invoice' in outcome) {
        return c.json({ ok: true, refund: outcome.refund, invoice: outcome.invoice }, 201);
      }
      return c.json(outcome, outcome.error === 'invoice_not_found' ? 404 : 409);
    });

    r.post('/day-close', requireRole('owner', 'receptionist'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const body = DayCloseInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);
      const { date, opening_cash_paise: opening, counted_cash_paise: counted } = body.data;
      if (date > todayIstDate()) return c.json({ error: 'day_not_started' }, 400);

      const run = clinicTx(c, async (tx) => {
        // Waits for payments in flight on this day; new ones wait for this (0002, assert_day_open).
        await lockDay(tx, ctx.clinicId, date);
        const [cash] = await tx.execute<{ received: string; refunded: string }>(sql`
          SELECT (SELECT coalesce(sum(amount_paise), 0) FROM dk_billing_payments
                   WHERE clinic_id = ${ctx.clinicId}::uuid AND method = 'cash'
                     AND received_on = ${date}::date) AS received,
                 (SELECT coalesce(sum(amount_paise), 0) FROM dk_billing_refunds
                   WHERE clinic_id = ${ctx.clinicId}::uuid AND method = 'cash'
                     AND refunded_on = ${date}::date) AS refunded
        `);
        const received = Number(cash?.received ?? 0);
        const refunded = Number(cash?.refunded ?? 0);
        if (received - refunded !== body.data.seen_net_cash_paise) return { error: 'day_changed' };
        const expected = opening + received - refunded;
        const difference = counted - expected;
        const note = body.data.note || null;
        if (difference !== 0 && !note) {
          return { error: 'note_required', difference_paise: difference };
        }

        const [close] = await tx.execute<DayCloseRow>(sql`
          INSERT INTO dk_billing_day_closes (
            clinic_id, business_date, opening_cash_paise, cash_received_paise, cash_refunded_paise,
            expected_cash_paise, counted_cash_paise, difference_paise, note, closed_by
          )
          VALUES (
            ${ctx.clinicId}::uuid, ${date}::date, ${opening}, ${received}, ${refunded},
            ${expected}, ${counted}, ${difference}, ${note}, ${ctx.userId}::uuid
          )
          RETURNING ${DAY_CLOSE_COLUMNS}
        `);
        if (!close) throw new Error('failed_to_close_day');

        // The note is free text, so it stays out of the audit log (ids and numbers only).
        await tx.execute(sql`
          INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
          VALUES (
            ${ctx.clinicId}::uuid, ${ctx.userId}::uuid, 'billing.day_closed', 'billing_day_close',
            ${close.id}::uuid,
            ${JSON.stringify({
              date,
              opening_cash_paise: opening,
              cash_received_paise: received,
              cash_refunded_paise: refunded,
              expected_cash_paise: expected,
              counted_cash_paise: counted,
              difference_paise: difference,
            })}::text::jsonb
          )
        `);
        return { error: null, close: dayCloseDto(close) };
      });

      const outcome = await orRefusal(run);
      if ('close' in outcome) return c.json({ ok: true, day_close: outcome.close }, 201);
      return c.json(outcome, outcome.error === 'note_required' ? 400 : 409);
    });

    r.post('/day-close/reopen', requireRole('owner'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const body = DayReopenInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);

      const reopened = await clinicTx(c, async (tx) => {
        await lockDay(tx, ctx.clinicId, body.data.date);
        const [row] = await tx.execute<{ id: string }>(sql`
          UPDATE dk_billing_day_closes
             SET reopened_by = ${ctx.userId}::uuid, reopened_at = now(),
                 reopen_reason = ${body.data.reason}
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND business_date = ${body.data.date}::date
             AND reopened_at IS NULL
          RETURNING id
        `);
        if (!row) return false;
        await tx.execute(sql`
          INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
          VALUES (
            ${ctx.clinicId}::uuid, ${ctx.userId}::uuid, 'billing.day_reopened', 'billing_day_close',
            ${row.id}::uuid, ${JSON.stringify({ date: body.data.date })}::text::jsonb
          )
        `);
        return true;
      });
      if (!reopened) return c.json({ error: 'day_not_closed' }, 409);
      return c.json({ ok: true, date: body.data.date });
    });

    r.get('/invoices/:id/receipt', requireRole('owner', 'receptionist', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const idCheck = UuidParamSchema.safeParse(c.req.param('id'));
      if (!idCheck.success) return c.json({ error: 'invalid_invoice_id' }, 400);

      const invoiceId = idCheck.data;

      const data = await clinicTx(c, async (tx) => {
        const [invoice] = await tx.execute<InvoiceRow>(sql`
            SELECT i.id,
                   i.clinic_id,
                   i.encounter_id,
                   i.patient_id,
                   p.full_name AS patient_name,
                   p.phone AS patient_phone,
                   e.token_number,
                   i.invoice_number,
                   i.invoice_date::text AS invoice_date,
                   i.seq_number,
                   i.status,
                   i.clinic_gstin,
                   i.subtotal_paise,
                   i.cgst_paise,
                   i.sgst_paise,
                   i.total_paise,
                   i.paid_paise,
                   i.refunded_paise,
                   i.note,
                   i.issued_at::text AS issued_at,
                   i.paid_at::text AS paid_at
              FROM dk_billing_invoices i
              JOIN patients p
                ON p.clinic_id = i.clinic_id
               AND p.id = i.patient_id
              LEFT JOIN encounters e
                ON e.clinic_id = i.clinic_id
               AND e.id = i.encounter_id
             WHERE i.clinic_id = ${ctx.clinicId}::uuid
               AND i.id = ${invoiceId}::uuid
             LIMIT 1
          `);
        if (!invoice) return null;

        const lineItems = await tx.execute<LineItemRow>(sql`
            SELECT id, invoice_id, category, description, quantity, unit_price_paise,
                   gst_bps, taxable_paise, cgst_paise, sgst_paise, line_total_paise, sort_order
              FROM dk_billing_line_items
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND invoice_id = ${invoiceId}::uuid
             ORDER BY sort_order ASC, created_at ASC
          `);

        const refunds = await tx.execute<RefundRow>(sql`
            SELECT id, invoice_id, amount_paise, method, reason, reference,
                   refunded_at::text AS refunded_at, refunded_on::text AS refunded_on
              FROM dk_billing_refunds
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND invoice_id = ${invoiceId}::uuid
             ORDER BY refunded_at DESC
          `);

        const payments = await tx.execute<PaymentRow>(sql`
            SELECT id, invoice_id, method, amount_paise, cash_tendered_paise, reference, received_by,
                   received_at::text AS received_at, received_on::text AS received_on
              FROM dk_billing_payments
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND invoice_id = ${invoiceId}::uuid
             ORDER BY received_at ASC
          `);

        return { invoice, lineItems, payments, refunds };
      });

      if (!data) return c.json({ error: 'invoice_not_found' }, 404);

      const duePaise = amountDuePaise(data.invoice);

      return c.json({
        ok: true,
        receipt: {
          clinic_name: defaultClinicName,
          clinic_gstin: data.invoice.clinic_gstin ?? (cfg.clinic_gstin || null),
          upi_vpa: cfg.upi_vpa || null,
          upi_payee_name: cfg.upi_payee_name || defaultClinicName,
          upi_uri: upiUriFor(data.invoice.invoice_number, duePaise),
          invoice: {
            ...data.invoice,
            due_paise: duePaise,
            remaining_paid_paise: Math.max(
              0,
              data.invoice.paid_paise - data.invoice.refunded_paise,
            ),
          },
          line_items: data.lineItems,
          payments: data.payments,
          refunds: data.refunds,
        },
      });
    });
  });
}

export const api = createBillingApi();

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = {
  'encounter.created': async () => {
    // Invoices are issued explicitly from /billing with patient/encounter linkage; no duplicate PHI stored on encounter.created.
  },
  'invoice.paid': async () => {
    // Read live from event_outbox instead: dk_billing_check_payment() (0002) refuses a visit that
    // the fee tally already published a payment for, in the same transaction as the payment.
  },
};
