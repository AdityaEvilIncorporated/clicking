import type { Tx } from '@clinic-os/db/client';
import {
  checkMeter,
  clinicDoctors,
  clinicSettings,
  clinicTx,
  defineDockApi,
  requireFrontDesk,
  requireRole,
  sql,
  type DockApi,
  type DockEnv,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import type { Context } from 'hono';
import { manifest, settings, type BillingSettings } from '../manifest';
import {
  issueBill,
  lockBillNumbers,
  payBill,
  readBillMoney,
  writeOffBill,
  type LineItemRow,
} from './bills';
import { cashOutsOfDay, cashPaidOutPaise, registerCashOutRoutes } from './cash-out';
import { orRefusal, type PaymentRow } from './money';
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
  PatientSearchInputSchema,
  RefundInvoiceInputSchema,
  todayIstDate,
  UuidParamSchema,
  WriteOffInputSchema,
  type InvoiceStatus,
  type PaymentMethod,
} from './schemas';
import { earlierDueDays, earlierUnbilledDays, unbilledVisits } from './owed';
import { visitPayments } from './visit-payments';

export interface BillingApiOptions {
  /** Fixed values over the clinic's own (tests). */
  settings?: Partial<BillingSettings>;
  clinicName?: string;
}

interface InvoiceRow {
  [key: string]: unknown;
  id: string;
  clinic_id: string;
  encounter_id: string | null;
  patient_id: string;
  patient_code: string;
  patient_name: string;
  patient_phone: string;
  doctor_id: string | null;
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
  write_off_reason: string | null;
  issued_at: string;
  paid_at: string | null;
}

interface PatientBillRow {
  [key: string]: unknown;
  id: string;
  invoice_number: string;
  invoice_date: string;
  status: InvoiceStatus;
  total_paise: number;
  paid_paise: number;
  refunded_paise: number;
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
  cash_paid_out_paise: string;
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
  cash_paid_out_paise: Number(row.cash_paid_out_paise),
  expected_cash_paise: Number(row.expected_cash_paise),
  difference_paise: Number(row.difference_paise),
});

const DAY_CLOSE_COLUMNS = sql`
  id, business_date::text AS business_date, opening_cash_paise, cash_received_paise,
  cash_refunded_paise, cash_paid_out_paise, expected_cash_paise, counted_cash_paise,
  difference_paise, note, closed_at::text AS closed_at`;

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

/** Same key as dk_billing_assert_day_open() in 0002, exclusive. */
async function lockDay(tx: Tx, clinicId: string, date: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`billing-day:${clinicId}:${date}`}, 0))`,
  );
}

export function createBillingApi(options: BillingApiOptions = {}) {
  const configOf = async (tx: Tx, clinicId: string): Promise<BillingSettings> => ({
    ...(await clinicSettings(tx, clinicId, manifest.id, settings)),
    ...options.settings,
  });
  /** The clinic's own name, for its receipts and payment requests. Empty when it isn't known. */
  const clinicNameOf = (c: Context<DockEnv>): string => {
    const clinic = c.get('clinic');
    const name = clinic && c.get('entitlements')?.clinicName?.(clinic);
    return options.clinicName ?? (name || '');
  };
  /** Who a patient pays: the name the clinic chose for UPI, else the clinic's own name. */
  const withPayee = (c: Context<DockEnv>, cfg: BillingSettings): BillingSettings => ({
    ...cfg,
    upi_payee_name: cfg.upi_payee_name || clinicNameOf(c),
  });

  /** A UPI link for what is still due. None once nothing is due, so nobody pays twice. */
  const upiUriFor = (
    cfg: BillingSettings,
    invoiceNumber: string,
    duePaise: number,
  ): string | null =>
    cfg.upi_vpa && duePaise > 0
      ? buildUpiUri({
          vpa: cfg.upi_vpa,
          payeeName: cfg.upi_payee_name,
          amountPaise: duePaise,
          transactionNote: `Invoice ${invoiceNumber}`,
          transactionRef: invoiceNumber,
        })
      : null;

  const build: DockApi['build'] = (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    // Same database search as the patient directory (patient migration 0018). The text travels in the
    // body: addresses end up in logs and browser history (T-080).
    r.post('/patients/search', requireFrontDesk('owner', 'receptionist', 'doctor'), async (c) => {
      const body = PatientSearchInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);
      const patients = await clinicTx(c, (tx) =>
        tx.execute<{ id: string; patient_code: string; full_name: string; phone: string }>(sql`
            SELECT p.id, p.patient_code, p.full_name, p.phone
              FROM app.search_patients(${body.data.q}) hit
              JOIN patients p ON p.id = hit.patient_id
             ORDER BY hit.rank
          `),
      );
      return c.json({ ok: true, patients });
    });

    r.get('/summary', requireFrontDesk('owner', 'receptionist', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const rawDate = c.req.query('date');
      const parsedDate = rawDate ? DateParamSchema.safeParse(rawDate) : null;
      if (parsedDate && !parsedDate.success) {
        return c.json({ error: 'invalid_date' }, 400);
      }
      const targetDate = parsedDate ? parsedDate.data : todayIstDate();

      const people = (await c.get('clinicPeople')?.()) ?? [];

      const data = await clinicTx(c, async (tx) => {
        const invoiceRows = await tx.execute<InvoiceRow>(sql`
            SELECT i.id,
                   i.clinic_id,
                   i.encounter_id,
                   i.patient_id,
                   p.patient_code,
                   p.full_name AS patient_name,
                   p.phone AS patient_phone,
                   e.doctor_id,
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
                   i.write_off_reason,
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

        const cashOuts = await cashOutsOfDay(tx, ctx.clinicId, targetDate);
        const unbilled = await unbilledVisits(tx, ctx.clinicId, targetDate);
        const earlierDue = await earlierDueDays(tx, ctx.clinicId, targetDate);
        const earlierUnbilled = await earlierUnbilledDays(tx, ctx.clinicId, targetDate);

        const cfg = await configOf(tx, ctx.clinicId);
        const doctorIds = await clinicDoctors(tx);
        return {
          invoiceRows,
          lineRows,
          paymentRows,
          refundRows,
          closeRow,
          cashOuts,
          unbilled,
          earlierDue,
          earlierUnbilled,
          cfg,
          doctorIds,
        };
      });

      const doctors = people
        .filter((p) => data.doctorIds.has(p.id))
        .map((p) => ({ id: p.id, name: p.name, cabin: p.cabin ?? null }));
      const doctorMap = new Map(doctors.map((d) => [d.id, d]));
      const peopleMap = new Map(people.map((p) => [p.id, p]));
      const doctorInfo = (doctorId: string | null) => {
        if (!doctorId) return { name: null, cabin: null };
        const info = doctorMap.get(doctorId) ?? peopleMap.get(doctorId);
        return { name: info?.name ?? null, cabin: info?.cabin ?? null };
      };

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

      const cfg = withPayee(c, data.cfg);
      let outstandingPaise = 0;
      const byDoctorMap = new Map<
        string,
        {
          doctor_id: string | null;
          doctor_name: string;
          bill_count: number;
          billed_paise: number;
          collected_paise: number;
          due_paise: number;
        }
      >();
      const invoices = data.invoiceRows.map((inv) => {
        const duePaise = amountDuePaise(inv);
        const remainingPaidPaise = Math.max(0, inv.paid_paise - inv.refunded_paise);
        const doc = doctorInfo(inv.doctor_id);
        outstandingPaise += duePaise;
        const key = inv.doctor_id ?? 'unassigned';
        const bucket = byDoctorMap.get(key) ?? {
          doctor_id: inv.doctor_id,
          doctor_name: doc.name ?? 'Unassigned',
          bill_count: 0,
          billed_paise: 0,
          collected_paise: 0,
          due_paise: 0,
        };
        bucket.bill_count += 1;
        bucket.billed_paise += inv.total_paise;
        bucket.collected_paise += remainingPaidPaise;
        bucket.due_paise += duePaise;
        byDoctorMap.set(key, bucket);
        return {
          ...inv,
          doctor_name: doc.name,
          doctor_cabin: doc.cabin,
          token_prefix: cfg.token_prefix,
          due_paise: duePaise,
          remaining_paid_paise: remainingPaidPaise,
          upi_uri: upiUriFor(cfg, inv.invoice_number, duePaise),
          line_items: linesByInvoice.get(inv.id) ?? [],
          payments: paymentsByInvoice.get(inv.id) ?? [],
          refunds: refundsByInvoice.get(inv.id) ?? [],
        };
      });
      const unbilledWithDoctor = data.unbilled.map((v) => {
        const doc = doctorInfo(v.doctor_id);
        return { ...v, doctor_name: doc.name, doctor_cabin: doc.cabin };
      });
      const byDoctor = [...byDoctorMap.values()].sort(
        (a, b) => b.billed_paise - a.billed_paise || a.doctor_name.localeCompare(b.doctor_name),
      );

      return c.json({
        ok: true,
        date: targetDate,
        clinic_name: clinicNameOf(c),
        config: cfg,
        // Money by the day it moved, not by the day the bill was made.
        totals: calculateDayTotals(dayPayments, dayRefunds),
        outstanding_paise: outstandingPaise,
        day_payments: dayPayments,
        day_refunds: dayRefunds,
        cash_outs: data.cashOuts,
        cash_paid_out_paise: cashPaidOutPaise(data.cashOuts),
        day_close: data.closeRow ? dayCloseDto(data.closeRow) : null,
        can_reopen_day: c.get('role') === 'owner',
        can_write_off: c.get('role') === 'owner',
        doctors,
        by_doctor: byDoctor,
        unbilled_visits: unbilledWithDoctor,
        earlier_due: data.earlierDue,
        earlier_unbilled: data.earlierUnbilled,
        invoices,
      });
    });

    // One patient's bills. It also answers while the dock is off (readableWhenOff).
    r.get('/patients/:id/invoices', requireRole('owner', 'receptionist', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
      const id = UuidParamSchema.safeParse(c.req.param('id'));
      if (!id.success) return c.json({ error: 'invalid_patient_id' }, 400);

      const rows = await clinicTx(c, (tx) =>
        tx.execute<PatientBillRow>(sql`
          SELECT id, invoice_number, invoice_date::text AS invoice_date, status,
                 total_paise, paid_paise, refunded_paise
            FROM dk_billing_invoices
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND patient_id = ${id.data}::uuid
           ORDER BY invoice_date DESC, seq_number DESC
        `),
      );
      return c.json({
        ok: true,
        invoices: rows.map((bill) => ({ ...bill, due_paise: amountDuePaise(bill) })),
      });
    });

    r.post(
      '/invoices',
      requireFrontDesk('owner', 'receptionist', 'doctor'),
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
          totals = calculateInvoiceTotals(input.line_items, input.gst_mode);
        } catch {
          return c.json({ error: 'amount_overflow' }, 400);
        }
        const run = clinicTx(c, async (tx) => {
          const [patient] = await tx.execute<{
            id: string;
            patient_code: string;
            full_name: string;
            phone: string;
          }>(sql`
            SELECT id, patient_code, full_name, phone
              FROM patients
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${input.patient_id}::uuid
             LIMIT 1
          `);
          if (!patient) return { error: 'patient_not_found' as const };

          let encounterId = input.encounter_id ?? null;
          let doctorId: string | null = null;
          if (input.encounter_id) {
            const [enc] = await tx.execute<{ id: string; doctor_id: string | null }>(sql`
              SELECT id, doctor_id
                FROM encounters
               WHERE clinic_id = ${ctx.clinicId}::uuid
                 AND id = ${input.encounter_id}::uuid
               LIMIT 1
            `);
            if (!enc) return { error: 'encounter_not_found' as const };
            doctorId = enc.doctor_id;
          } else if (input.encounter_id === undefined) {
            // Link the visit, so the same fee can't be taken here and in the fee tally (README).
            // With several visits that day, the one the fee tally was paid for comes first.
            const [visit] = await tx.execute<{ id: string; doctor_id: string | null }>(sql`
              SELECT e.id, e.doctor_id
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
            doctorId = visit?.doctor_id ?? null;
          }

          const cfg = await configOf(tx, ctx.clinicId);
          await lockBillNumbers(tx, ctx.clinicId, invoiceDate);
          const { inserted, lineItems, payments, bill } = await issueBill(tx, {
            clinicId: ctx.clinicId,
            userId: ctx.userId,
            patientId: input.patient_id,
            encounterId,
            invoiceDate,
            invoicePrefix: cfg.invoice_prefix,
            clinicGstin:
              input.clinic_gstin !== undefined ? input.clinic_gstin : cfg.clinic_gstin || null,
            note: input.note ?? null,
            totals,
            payments: input.payments,
          });

          return {
            error: null,
            invoice: {
              ...inserted,
              ...bill,
              clinic_id: ctx.clinicId,
              encounter_id: encounterId,
              doctor_id: doctorId,
              patient_id: patient.id,
              patient_code: patient.patient_code,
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

    r.post(
      '/invoices/:id/payments',
      requireFrontDesk('owner', 'receptionist', 'doctor'),
      async (c) => {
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

          const { payments, bill } = await payBill(
            tx,
            {
              id: locked.id,
              clinicId: ctx.clinicId,
              patientId: locked.patient_id,
              encounterId: locked.encounter_id,
              invoiceNumber: locked.invoice_number,
            },
            body.data.payments,
            ctx.userId,
          );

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
      },
    );

    // Staff who take money can't also decide that it isn't owed, as with reopening a closed day.
    r.post('/invoices/:id/write-off', requireRole('owner'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const idCheck = UuidParamSchema.safeParse(c.req.param('id'));
      if (!idCheck.success) return c.json({ error: 'invalid_invoice_id' }, 400);
      const body = WriteOffInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);

      const run = clinicTx(c, async (tx) => {
        const locked = await lockBill(tx, ctx.clinicId, idCheck.data);
        if (!locked) return { error: 'invoice_not_found' };
        const duePaise = amountDuePaise(locked);
        if (duePaise === 0) return { error: 'already_settled' };
        if (duePaise !== body.data.expected_due_paise) {
          return { error: 'due_changed', due_paise: duePaise };
        }
        const bill = await writeOffBill(
          tx,
          { id: locked.id, clinicId: ctx.clinicId, invoiceNumber: locked.invoice_number, duePaise },
          body.data.reason,
          ctx.userId,
        );
        return {
          error: null,
          invoice: { id: locked.id, invoice_number: locked.invoice_number, ...bill },
        };
      });

      const outcome = await orRefusal(run);
      if ('invoice' in outcome) return c.json({ ok: true, invoice: outcome.invoice }, 201);
      return c.json(outcome, outcome.error === 'invoice_not_found' ? 404 : 409);
    });

    r.post('/invoices/:id/refund', requireFrontDesk('owner', 'receptionist'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const idCheck = UuidParamSchema.safeParse(c.req.param('id'));
      if (!idCheck.success) return c.json({ error: 'invalid_invoice_id' }, 400);

      const body = RefundInvoiceInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);

      const invoiceId = idCheck.data;

      const run = clinicTx(c, async (tx) => {
        if (!(await configOf(tx, ctx.clinicId)).allow_refunds) return { error: 'refunds_disabled' };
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
      if (outcome.error === 'refunds_disabled') return c.json(outcome, 403);
      return c.json(outcome, outcome.error === 'invoice_not_found' ? 404 : 409);
    });

    registerCashOutRoutes(r);

    r.post('/day-close', requireFrontDesk('owner', 'receptionist'), async (c) => {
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
        const paidOut = cashPaidOutPaise(await cashOutsOfDay(tx, ctx.clinicId, date));
        const net = received - refunded - paidOut;
        if (net !== body.data.seen_net_cash_paise) return { error: 'day_changed' };
        const expected = opening + net;
        const difference = counted - expected;
        const note = body.data.note || null;
        if (difference !== 0 && !note) {
          return { error: 'note_required', difference_paise: difference };
        }

        const [close] = await tx.execute<DayCloseRow>(sql`
          INSERT INTO dk_billing_day_closes (
            clinic_id, business_date, opening_cash_paise, cash_received_paise, cash_refunded_paise,
            cash_paid_out_paise, expected_cash_paise, counted_cash_paise, difference_paise, note, closed_by
          )
          VALUES (
            ${ctx.clinicId}::uuid, ${date}::date, ${opening}, ${received}, ${refunded},
            ${paidOut}, ${expected}, ${counted}, ${difference}, ${note}, ${ctx.userId}::uuid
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
              cash_paid_out_paise: paidOut,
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
      const people = (await c.get('clinicPeople')?.()) ?? [];

      const data = await clinicTx(c, async (tx) => {
        const [invoice] = await tx.execute<InvoiceRow>(sql`
            SELECT i.id,
                   i.clinic_id,
                   i.encounter_id,
                   i.patient_id,
                   p.patient_code,
                   p.full_name AS patient_name,
                   p.phone AS patient_phone,
                   e.doctor_id,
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
                   i.write_off_reason,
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

        return { invoice, lineItems, payments, refunds, cfg: await configOf(tx, ctx.clinicId) };
      });

      if (!data) return c.json({ error: 'invoice_not_found' }, 404);

      const cfg = withPayee(c, data.cfg);
      const duePaise = amountDuePaise(data.invoice);
      const doc = data.invoice.doctor_id
        ? people.find((p) => p.id === data.invoice.doctor_id)
        : undefined;
      // An old bill of a switched-off dock can be read and printed, but takes no payment.
      const upiVpa = c.get('entitlement')?.enabled ? cfg.upi_vpa : '';
      const hasGst =
        data.invoice.cgst_paise + data.invoice.sgst_paise > 0 ||
        data.lineItems.some((li) => li.gst_bps > 0);

      return c.json({
        ok: true,
        receipt: {
          clinic_name: clinicNameOf(c),
          clinic_gstin: data.invoice.clinic_gstin ?? (hasGst ? cfg.clinic_gstin || null : null),
          upi_vpa: upiVpa || null,
          upi_payee_name: cfg.upi_payee_name,
          upi_uri: upiUriFor({ ...cfg, upi_vpa: upiVpa }, data.invoice.invoice_number, duePaise),
          invoice: {
            ...data.invoice,
            doctor_name: doc?.name ?? null,
            doctor_cabin: doc?.cabin ?? null,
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
  };
  return defineDockApi(manifest, build, {
    readableWhenOff: ['/patients/:id/invoices', '/invoices/:id/receipt'],
  });
}

export const api: DockApi = {
  ...createBillingApi(),
  capabilities: { 'payments.bill': visitPayments },
};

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
