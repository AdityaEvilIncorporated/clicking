import {
  checkMeter,
  clinicTx,
  defineDockApi,
  publish,
  requireRole,
  sql,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import { manifest, settings, type BillingSettings } from '../manifest';
import {
  buildUpiUri,
  calculateInvoiceTotals,
  CreateInvoiceInputSchema,
  DateParamSchema,
  formatInvoiceNumber,
  RefundInvoiceInputSchema,
  SettleInvoiceInputSchema,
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
  payment_method: PaymentMethod | null;
  upi_reference: string | null;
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
}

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

export function createBillingApi(options: BillingApiOptions = {}) {
  const cfg = settings.parse(options.settings ?? {});
  const defaultClinicName = options.clinicName ?? 'Clinic OS';

  return defineDockApi(manifest, (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    r.get(
      '/patients',
      requireRole('owner', 'receptionist', 'doctor'),
      async (c) => {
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
      },
    );

    r.get(
      '/summary',
      requireRole('owner', 'receptionist', 'doctor'),
      async (c) => {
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
                   i.payment_method,
                   i.upi_reference,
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

          const refundRows =
            invoiceRows.length > 0
              ? await tx.execute<RefundRow>(sql`
                  SELECT rf.id,
                         rf.invoice_id,
                         rf.amount_paise,
                         rf.method,
                         rf.reason,
                         rf.reference,
                         rf.refunded_at::text AS refunded_at
                    FROM dk_billing_refunds rf
                    JOIN dk_billing_invoices i
                      ON i.clinic_id = rf.clinic_id
                     AND i.id = rf.invoice_id
                   WHERE rf.clinic_id = ${ctx.clinicId}::uuid
                     AND i.invoice_date = ${targetDate}::date
                   ORDER BY rf.refunded_at DESC
                `)
              : [];

          return { invoiceRows, lineRows, refundRows };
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

        let cashPaise = 0;
        let upiPaise = 0;
        let cardPaise = 0;
        let otherPaise = 0;
        let pendingPaise = 0;
        let refundedPaise = 0;
        let totalPaidPaise = 0;
        let paidCount = 0;
        let dueCount = 0;

        const invoices = data.invoiceRows.map((inv) => {
          const lineItems = linesByInvoice.get(inv.id) ?? [];
          const refunds = refundsByInvoice.get(inv.id) ?? [];
          const remainingPaidPaise = Math.max(0, inv.paid_paise - inv.refunded_paise);

          if (inv.status === 'due') {
            pendingPaise += inv.total_paise;
            dueCount += 1;
          } else {
            paidCount += 1;
            totalPaidPaise += inv.paid_paise;
            refundedPaise += inv.refunded_paise;
            if (inv.payment_method === 'cash') cashPaise += inv.paid_paise;
            else if (inv.payment_method === 'upi') upiPaise += inv.paid_paise;
            else if (inv.payment_method === 'card') cardPaise += inv.paid_paise;
            else otherPaise += inv.paid_paise;
          }

          const upiUri =
            cfg.upi_vpa &&
            inv.total_paise > 0 &&
            inv.status !== 'refunded' &&
            (inv.status === 'due' || remainingPaidPaise > 0)
              ? buildUpiUri({
                  vpa: cfg.upi_vpa,
                  payeeName: cfg.upi_payee_name || defaultClinicName,
                  amountPaise: inv.status === 'due' ? inv.total_paise : remainingPaidPaise,
                  transactionNote: `Invoice ${inv.invoice_number}`,
                  transactionRef: inv.invoice_number,
                })
              : null;

          return {
            ...inv,
            remaining_paid_paise: remainingPaidPaise,
            upi_uri: upiUri,
            line_items: lineItems,
            refunds,
          };
        });

        return c.json({
          ok: true,
          date: targetDate,
          clinic_name: defaultClinicName,
          config: cfg,
          totals: {
            total_paise: totalPaidPaise,
            net_paise: totalPaidPaise - refundedPaise,
            cash_paise: cashPaise,
            upi_paise: upiPaise,
            card_paise: cardPaise,
            other_paise: otherPaise,
            pending_paise: pendingPaise,
            refunded_paise: refundedPaise,
            paid_count: paidCount,
            due_count: dueCount,
            invoice_count: invoices.length,
          },
          invoices,
        });
      },
    );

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
        const shouldSettle =
          Boolean(input.payment_method) && input.settle_immediately !== false;
        const paymentMethod: PaymentMethod | null = shouldSettle
          ? (input.payment_method ?? null)
          : null;
        const upiReference =
          shouldSettle && paymentMethod === 'upi' ? (input.upi_reference ?? null) : null;
        const status: InvoiceStatus = shouldSettle ? 'paid' : 'due';
        const paidPaise = shouldSettle ? totals.total_paise : 0;
        const clinicGstin =
          input.clinic_gstin !== undefined
            ? input.clinic_gstin
            : cfg.clinic_gstin
              ? cfg.clinic_gstin
              : null;

        const outcome = await clinicTx(c, async (tx) => {
          const [patient] = await tx.execute<{ id: string; full_name: string; phone: string }>(sql`
            SELECT id, full_name, phone
              FROM patients
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${input.patient_id}::uuid
             LIMIT 1
          `);
          if (!patient) return { error: 'patient_not_found' as const };

          if (input.encounter_id) {
            const [enc] = await tx.execute<{ id: string }>(sql`
              SELECT id
                FROM encounters
               WHERE clinic_id = ${ctx.clinicId}::uuid
                 AND id = ${input.encounter_id}::uuid
               LIMIT 1
            `);
            if (!enc) return { error: 'encounter_not_found' as const };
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
            status: InvoiceStatus;
            payment_method: PaymentMethod | null;
            upi_reference: string | null;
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
          }>(sql`
            INSERT INTO dk_billing_invoices (
              clinic_id, encounter_id, patient_id, invoice_number, invoice_date, seq_number,
              status, payment_method, upi_reference, clinic_gstin,
              subtotal_paise, cgst_paise, sgst_paise, total_paise, paid_paise, refunded_paise,
              note, issued_by, paid_at
            )
            VALUES (
              ${ctx.clinicId}::uuid,
              ${input.encounter_id ?? null}::uuid,
              ${input.patient_id}::uuid,
              ${invoiceNumber},
              ${invoiceDate}::date,
              ${seqNumber},
              ${status},
              ${paymentMethod},
              ${upiReference},
              ${clinicGstin},
              ${totals.subtotal_paise},
              ${totals.cgst_paise},
              ${totals.sgst_paise},
              ${totals.total_paise},
              ${paidPaise},
              0,
              ${input.note ?? null},
              ${ctx.userId}::uuid,
              ${shouldSettle ? sql`now()` : sql`NULL`}
            )
            RETURNING id, invoice_number, invoice_date::text AS invoice_date, seq_number,
                      status, payment_method, upi_reference, clinic_gstin,
                      subtotal_paise, cgst_paise, sgst_paise, total_paise, paid_paise,
                      refunded_paise, note, issued_at::text AS issued_at, paid_at::text AS paid_at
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

          if (shouldSettle && paymentMethod && totals.total_paise > 0) {
            await publish(tx, {
              clinic_id: ctx.clinicId,
              type: 'invoice.paid',
              version: 1,
              idempotency_key: `billing:${inserted.id}:paid:${totals.total_paise}`,
              payload: {
                invoice_id: inserted.id,
                patient_id: input.patient_id,
                encounter_id: input.encounter_id ?? null,
                amount_paise: totals.total_paise,
                currency: 'INR',
                method: paymentMethod,
              },
            });
          }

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
                status,
                total_paise: totals.total_paise,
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
              clinic_id: ctx.clinicId,
              encounter_id: input.encounter_id ?? null,
              patient_id: patient.id,
              patient_name: patient.full_name,
              patient_phone: patient.phone,
              remaining_paid_paise: inserted.paid_paise,
              line_items: lineItems,
              refunds: [] as RefundRow[],
            },
          };
        });

        if (outcome.error === 'patient_not_found') {
          return c.json({ error: 'patient_not_found' }, 404);
        }
        if (outcome.error === 'encounter_not_found') {
          return c.json({ error: 'encounter_not_found' }, 404);
        }

        return c.json({ ok: true, invoice: outcome.invoice }, 201);
      },
    );

    r.post(
      '/invoices/:id/settle',
      requireRole('owner', 'receptionist', 'doctor'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

        const idCheck = UuidParamSchema.safeParse(c.req.param('id'));
        if (!idCheck.success) return c.json({ error: 'invalid_invoice_id' }, 400);

        const body = SettleInvoiceInputSchema.safeParse(await c.req.json().catch(() => null));
        if (!body.success) return c.json({ error: 'invalid_body' }, 400);

        const invoiceId = idCheck.data;
        const upiRef =
          body.data.payment_method === 'upi' ? (body.data.upi_reference ?? null) : null;

        const outcome = await clinicTx(c, async (tx) => {
          const [locked] = await tx.execute<InvoiceLockRow>(sql`
            SELECT id, encounter_id, patient_id, invoice_number, status,
                   total_paise, paid_paise, refunded_paise
              FROM dk_billing_invoices
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${invoiceId}::uuid
             FOR UPDATE
          `);
          if (!locked) return { error: 'invoice_not_found' as const };
          if (locked.status !== 'due') {
            return { error: 'already_settled' as const };
          }

          const [updated] = await tx.execute<{
            id: string;
            invoice_number: string;
            status: InvoiceStatus;
            payment_method: PaymentMethod | null;
            upi_reference: string | null;
            total_paise: number;
            paid_paise: number;
            refunded_paise: number;
            paid_at: string | null;
          }>(sql`
            UPDATE dk_billing_invoices
               SET status = 'paid',
                   payment_method = ${body.data.payment_method},
                   upi_reference = ${upiRef},
                   paid_paise = total_paise,
                   paid_at = now()
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${invoiceId}::uuid
            RETURNING id, invoice_number, status, payment_method, upi_reference,
                      total_paise, paid_paise, refunded_paise, paid_at::text AS paid_at
          `);
          if (!updated) throw new Error('failed_to_settle_invoice');

          if (updated.total_paise > 0) {
            await publish(tx, {
              clinic_id: ctx.clinicId,
              type: 'invoice.paid',
              version: 1,
              idempotency_key: `billing:${updated.id}:paid:${updated.total_paise}`,
              payload: {
                invoice_id: updated.id,
                patient_id: locked.patient_id,
                encounter_id: locked.encounter_id,
                amount_paise: updated.total_paise,
                currency: 'INR',
                method: body.data.payment_method,
              },
            });
          }

          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'invoice.settled',
              'invoice',
              ${updated.id}::uuid,
              ${JSON.stringify({
                invoice_number: updated.invoice_number,
                method: body.data.payment_method,
                amount_paise: updated.total_paise,
              })}::text::jsonb
            )
          `);

          return {
            error: null,
            invoice: {
              ...updated,
              remaining_paid_paise: Math.max(0, updated.paid_paise - updated.refunded_paise),
            },
          };
        });

        if (outcome.error === 'invoice_not_found') {
          return c.json({ error: 'invoice_not_found' }, 404);
        }
        if (outcome.error === 'already_settled') {
          return c.json({ error: 'already_settled' }, 409);
        }

        return c.json({ ok: true, invoice: outcome.invoice });
      },
    );

    r.post(
      '/invoices/:id/refund',
      requireRole('owner', 'receptionist'),
      async (c) => {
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

        const outcome = await clinicTx(c, async (tx) => {
          const [locked] = await tx.execute<InvoiceLockRow>(sql`
            SELECT id, encounter_id, patient_id, invoice_number, status,
                   total_paise, paid_paise, refunded_paise
              FROM dk_billing_invoices
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${invoiceId}::uuid
             FOR UPDATE
          `);
          if (!locked) return { error: 'invoice_not_found' as const };

          const remainingPaidPaise = Math.max(0, locked.paid_paise - locked.refunded_paise);
          if (locked.status === 'due' || remainingPaidPaise <= 0) {
            return {
              error: 'refund_exceeds_paid' as const,
              remaining_paid_paise: 0,
            };
          }
          if (body.data.amount_paise > remainingPaidPaise) {
            return {
              error: 'refund_exceeds_paid' as const,
              remaining_paid_paise: remainingPaidPaise,
            };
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
            RETURNING id, invoice_id, amount_paise, method, reason, reference, refunded_at::text AS refunded_at
          `);
          if (!refund) throw new Error('failed_to_insert_refund');

          const nextRefundedPaise = locked.refunded_paise + body.data.amount_paise;
          const nextStatus: InvoiceStatus =
            nextRefundedPaise >= locked.paid_paise ? 'refunded' : 'partially_refunded';

          const [updated] = await tx.execute<{
            id: string;
            invoice_number: string;
            status: InvoiceStatus;
            paid_paise: number;
            refunded_paise: number;
          }>(sql`
            UPDATE dk_billing_invoices
               SET refunded_paise = ${nextRefundedPaise},
                   status = ${nextStatus}
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${invoiceId}::uuid
            RETURNING id, invoice_number, status, paid_paise, refunded_paise
          `);
          if (!updated) throw new Error('failed_to_update_invoice_refund');

          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'invoice.refunded',
              'invoice',
              ${updated.id}::uuid,
              ${JSON.stringify({
                invoice_number: updated.invoice_number,
                refund_amount_paise: body.data.amount_paise,
                total_refunded_paise: nextRefundedPaise,
                method: body.data.method,
                status: nextStatus,
              })}::text::jsonb
            )
          `);

          return {
            error: null,
            refund,
            invoice: {
              ...updated,
              remaining_paid_paise: Math.max(0, updated.paid_paise - updated.refunded_paise),
            },
          };
        });

        if (outcome.error === 'invoice_not_found') {
          return c.json({ error: 'invoice_not_found' }, 404);
        }
        if (outcome.error === 'refund_exceeds_paid') {
          return c.json(
            {
              error: 'refund_exceeds_paid',
              remaining_paid_paise: outcome.remaining_paid_paise,
            },
            409,
          );
        }

        return c.json({ ok: true, refund: outcome.refund, invoice: outcome.invoice }, 201);
      },
    );

    r.get(
      '/invoices/:id/receipt',
      requireRole('owner', 'receptionist', 'doctor'),
      async (c) => {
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
                   i.payment_method,
                   i.upi_reference,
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
            SELECT id, invoice_id, amount_paise, method, reason, reference, refunded_at::text AS refunded_at
              FROM dk_billing_refunds
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND invoice_id = ${invoiceId}::uuid
             ORDER BY refunded_at DESC
          `);

          return { invoice, lineItems, refunds };
        });

        if (!data) return c.json({ error: 'invoice_not_found' }, 404);

        const remainingPaidPaise = Math.max(
          0,
          data.invoice.paid_paise - data.invoice.refunded_paise,
        );
        const isRefunded =
          data.invoice.status === 'refunded' ||
          (data.invoice.status !== 'due' && remainingPaidPaise <= 0);
        const qrAmountPaise =
          data.invoice.status === 'due' ? data.invoice.total_paise : remainingPaidPaise;

        const upiUri =
          cfg.upi_vpa && !isRefunded && qrAmountPaise > 0
            ? buildUpiUri({
                vpa: cfg.upi_vpa,
                payeeName: cfg.upi_payee_name || defaultClinicName,
                amountPaise: qrAmountPaise,
                transactionNote: `Invoice ${data.invoice.invoice_number}`,
                transactionRef: data.invoice.invoice_number,
              })
            : null;

        return c.json({
          ok: true,
          receipt: {
            clinic_name: defaultClinicName,
            clinic_gstin: data.invoice.clinic_gstin ?? (cfg.clinic_gstin || null),
            upi_vpa: cfg.upi_vpa || null,
            upi_payee_name: cfg.upi_payee_name || defaultClinicName,
            upi_uri: upiUri,
            invoice: {
              ...data.invoice,
              remaining_paid_paise: remainingPaidPaise,
            },
            line_items: data.lineItems,
            refunds: data.refunds,
          },
        });
      },
    );
  });
}

export const api = createBillingApi();

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = {
  'encounter.created': async () => {
    // Invoices are issued explicitly from /billing with patient/encounter linkage; no duplicate PHI stored on encounter.created.
  },
};
