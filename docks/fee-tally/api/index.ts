import type { Tx } from '@clinic-os/db/client';
import {
  checkMeter,
  clinicSettings,
  clinicTx,
  defineDockApi,
  doctorFees,
  publish,
  requireFrontDesk,
  requireRole,
  sql,
  type DockApi,
  type DockSubscriptions,
  type VisitPayments,
} from '@clinic-os/dock-sdk/server';
import { manifest, settings } from '../manifest';
import { cashOutsOfDay, cashPaidOutPaise, registerCashOutRoutes } from './cash-out';
import { orRefusal, refusalCode } from './money';
import {
  DateParamSchema,
  DayCloseInputSchema,
  DayReopenInputSchema,
  makeReceiptNumber,
  RecordFeeInputSchema,
  todayIstDate,
  type FeeStatus,
} from './schemas';

export interface RecordFeeTxParams {
  clinicId: string;
  encounterId: string;
  patientId: string;
  actorUserId: string | null;
  feeStatus: FeeStatus;
  amountPaise: number;
  upiReference?: string | null;
  note?: string | null;
}

export interface RecordedFeeEntry {
  [key: string]: unknown;
  id: string;
  clinic_id: string;
  encounter_id: string;
  patient_id: string;
  fee_status: FeeStatus;
  amount_paise: number;
  upi_reference: string | null;
  receipt_number: string | null;
  note: string | null;
  recorded_at: string;
}

/** Same key as dk_fee_tally_assert_day_open() in 0002, exclusive. */
async function lockDay(tx: Tx, clinicId: string, date: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`fee-tally-day:${clinicId}:${date}`}, 0))`,
  );
}

interface DayCloseRow {
  [key: string]: unknown;
  id: string;
  business_date: string;
  carried_over: boolean;
  opening_cash_paise: number | null;
  cash_received_paise: string;
  cash_paid_out_paise: string;
  expected_cash_paise: string | null;
  counted_cash_paise: number | null;
  difference_paise: string | null;
  note: string | null;
  closed_at: string;
}

const DAY_CLOSE_COLUMNS = sql`
  id, business_date::text AS business_date, carried_over, opening_cash_paise, cash_received_paise,
  cash_paid_out_paise, expected_cash_paise, counted_cash_paise, difference_paise, note,
  closed_at::text AS closed_at`;

const toNumber = (v: string | null): number | null => (v === null ? null : Number(v));

/** bigint columns arrive as strings. */
const dayCloseDto = (row: DayCloseRow) => ({
  ...row,
  cash_received_paise: Number(row.cash_received_paise),
  cash_paid_out_paise: Number(row.cash_paid_out_paise),
  expected_cash_paise: toNumber(row.expected_cash_paise),
  difference_paise: toNumber(row.difference_paise),
});

/**
 * Inserts or updates a visit fee tally entry inside an open clinic transaction, emits `invoice.paid`
 * to `event_outbox` when settled (Cash/UPI, amount > 0), and appends an audit log entry.
 */
export async function upsertFeeTallyEntry(
  tx: Tx,
  params: RecordFeeTxParams,
): Promise<RecordedFeeEntry> {
  const dateStr = todayIstDate();
  const receiptNumber =
    params.feeStatus === 'due' ? null : makeReceiptNumber(dateStr, params.encounterId);
  const upiRef = params.feeStatus === 'upi' ? (params.upiReference ?? null) : null;
  const note = params.note ?? null;

  // A due row first (it holds no money), so the update below sees the visit's real old status.
  await tx.execute(sql`
    INSERT INTO dk_fee_tally_entries (
      clinic_id, encounter_id, patient_id, fee_status, amount_paise, recorded_by
    )
    VALUES (
      ${params.clinicId}::uuid, ${params.encounterId}::uuid, ${params.patientId}::uuid, 'due',
      ${params.amountPaise},
      coalesce(${params.actorUserId}::uuid, app.current_user_id(), ${params.clinicId}::uuid)
    )
    ON CONFLICT (clinic_id, encounter_id) DO NOTHING
  `);

  // Correcting a payment (cash to UPI, the amount) keeps it on the day the money came in.
  const [entry] = await tx.execute<RecordedFeeEntry>(sql`
    UPDATE dk_fee_tally_entries
       SET fee_status = ${params.feeStatus},
           amount_paise = ${params.amountPaise},
           upi_reference = ${upiRef},
           receipt_number = coalesce(receipt_number, ${receiptNumber}),
           note = coalesce(${note}, note),
           recorded_by = coalesce(${params.actorUserId}::uuid, app.current_user_id(), ${params.clinicId}::uuid),
           recorded_at = CASE
             WHEN fee_status <> 'due' AND ${params.feeStatus} <> 'due' THEN recorded_at
             ELSE now()
           END
     WHERE clinic_id = ${params.clinicId}::uuid
       AND encounter_id = ${params.encounterId}::uuid
    RETURNING id, clinic_id, encounter_id, patient_id, fee_status, amount_paise,
              upi_reference, receipt_number, note, recorded_at::text
  `);

  if (!entry) {
    throw new Error('upsertFeeTallyEntry returned no row');
  }

  if (params.feeStatus !== 'due' && params.amountPaise > 0) {
    await publish(tx, {
      clinic_id: params.clinicId,
      type: 'invoice.paid',
      version: 1,
      idempotency_key: `fee-tally:${entry.id}:${params.feeStatus}:${params.amountPaise}`,
      payload: {
        invoice_id: entry.id,
        patient_id: params.patientId,
        encounter_id: params.encounterId,
        amount_paise: params.amountPaise,
        currency: 'INR',
        method: params.feeStatus,
      },
    });
  }

  await tx.execute(sql`
    INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
    VALUES (
      ${params.clinicId}::uuid,
      coalesce(${params.actorUserId}::uuid, app.current_user_id()),
      'fee.recorded',
      'encounter',
      ${params.encounterId}::uuid,
      ${JSON.stringify({
        fee_status: params.feeStatus,
        amount_paise: params.amountPaise,
        receipt_number: entry.receipt_number,
      })}::text::jsonb
    )
  `);

  return entry;
}

/** One change to a visit's fee at a time, so the status read after this stays true. */
async function lockVisitFee(tx: Tx, encounterId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`fee-tally-visit:${encounterId}`}, 0))`,
  );
}

/** Port 5 (`payments.record`): a fee taken at the front desk is saved as the visit's tally entry. */
export const visitPayments: VisitPayments = {
  // One fee and one method per visit (README). A clinic that splits payments uses Billing.
  takesSplit: false,

  async record(tx, input) {
    if (input.payments.length > 1) return { error: 'split_needs_billing' };
    const method: FeeStatus = input.payments[0]?.method ?? 'due';
    await lockVisitFee(tx, input.encounterId);
    const [now] = await tx.execute<{ fee_status: FeeStatus; amount_paise: number }>(sql`
      SELECT fee_status, amount_paise
        FROM dk_fee_tally_entries
       WHERE clinic_id = ${input.clinicId}::uuid AND encounter_id = ${input.encounterId}::uuid
    `);
    const before = now?.fee_status ?? 'due';
    if (before === method) return { error: null };
    try {
      await tx.transaction((sp) =>
        upsertFeeTallyEntry(sp, {
          clinicId: input.clinicId,
          encounterId: input.encounterId,
          patientId: input.patientId,
          actorUserId: input.userId,
          feeStatus: method,
          // Cash changed to UPI is the same money. Its amount is corrected on the Fee Tally screen.
          amountPaise: now && before !== 'due' ? now.amount_paise : input.amountPaise,
        }),
      );
    } catch (err) {
      const error = refusalCode(err);
      if (error) return { error };
      throw err;
    }
    return { error: null, meter: 'entries_recorded' };
  },

  async saved(tx, clinicId, encounterIds) {
    if (encounterIds.length === 0) return [];
    const rows = await tx.execute<{
      encounter_id: string;
      fee_status: 'cash' | 'upi';
      amount_paise: number;
    }>(sql`
      SELECT encounter_id, fee_status, amount_paise
        FROM dk_fee_tally_entries
       WHERE clinic_id = ${clinicId}::uuid
         AND fee_status <> 'due'
         AND encounter_id IN (${sql.join(
           encounterIds.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
    `);
    return rows.map((r) => ({
      encounterId: r.encounter_id,
      amountPaise: r.amount_paise,
      payments: [{ method: r.fee_status, amountPaise: r.amount_paise }],
    }));
  },
};

interface EncounterLookupRow {
  [key: string]: unknown;
  id: string;
  patient_id: string;
}

interface DaySummaryEntryRow {
  [key: string]: unknown;
  entry_id: string | null;
  encounter_id: string;
  patient_id: string;
  doctor_id: string | null;
  patient_name: string;
  patient_phone: string;
  token_number: number;
  encounter_status: string;
  fee_status: FeeStatus | null;
  amount_paise: number | null;
  upi_reference: string | null;
  receipt_number: string | null;
  note: string | null;
  recorded_at: string | null;
  /** The money came in on the day asked for. */
  paid_this_day: boolean;
  /** The visit was made on the day asked for. */
  visit_this_day: boolean;
  /** Billing has taken money for this visit, so it is not counted or collected here. */
  billed: boolean;
  encounter_created_at: string;
}

export function createFeeTallyApi() {
  return defineDockApi(manifest, (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    r.get('/summary', requireFrontDesk('owner', 'receptionist', 'doctor', 'nurse'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const rawDate = c.req.query('date');
      const dateStr = rawDate ? DateParamSchema.safeParse(rawDate) : null;
      if (dateStr && !dateStr.success) {
        return c.json({ error: 'invalid_date' }, 400);
      }
      const targetDate = dateStr ? dateStr.data : todayIstDate();

      const { rows, close, billingActive, cashOuts, config, fees } = await clinicTx(
        c,
        async (tx) => {
          const [flags] = await tx.execute<{ billing: boolean }>(
            sql`SELECT app.has_dock(${ctx.clinicId}::uuid, 'billing') AS billing`,
          );
          const [closeRow] = await tx.execute<DayCloseRow>(sql`
            SELECT ${DAY_CLOSE_COLUMNS}
              FROM dk_fee_tally_day_closes
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND business_date = ${targetDate}::date
               AND reopened_at IS NULL
          `);
          const visits = await tx.execute<DaySummaryEntryRow>(sql`
            SELECT f.id AS entry_id,
                   e.id AS encounter_id,
                   e.patient_id,
                   e.doctor_id,
                   p.full_name AS patient_name,
                   p.phone AS patient_phone,
                   e.token_number,
                   e.status AS encounter_status,
                   f.fee_status,
                   f.amount_paise,
                   f.upi_reference,
                   f.receipt_number,
                   f.note,
                   f.recorded_at::text AS recorded_at,
                   coalesce(
                     f.fee_status <> 'due'
                       AND (f.recorded_at AT TIME ZONE 'Asia/Kolkata')::date = ${targetDate}::date,
                     false
                   ) AS paid_this_day,
                   (e.created_at AT TIME ZONE 'Asia/Kolkata')::date = ${targetDate}::date AS visit_this_day,
                   EXISTS (
                     SELECT 1 FROM event_outbox o
                      WHERE o.clinic_id = e.clinic_id
                        AND o.type = 'invoice.paid'
                        AND o.idempotency_key LIKE 'billing:%'
                        AND o.payload ->> 'encounter_id' = e.id::text
                   ) AS billed,
                   e.created_at::text AS encounter_created_at
              FROM encounters e
              JOIN patients p
                ON p.clinic_id = e.clinic_id
               AND p.id = e.patient_id
              LEFT JOIN dk_fee_tally_entries f
                ON f.clinic_id = e.clinic_id
               AND f.encounter_id = e.id
             WHERE e.clinic_id = ${ctx.clinicId}::uuid
               -- A cancelled visit owes nothing, but money taken for it is still in the drawer.
               AND (e.status <> 'cancelled' OR f.fee_status IN ('cash', 'upi'))
               AND (
                 (e.created_at AT TIME ZONE 'Asia/Kolkata')::date = ${targetDate}::date
                 OR (f.recorded_at IS NOT NULL AND (f.recorded_at AT TIME ZONE 'Asia/Kolkata')::date = ${targetDate}::date)
               )
             ORDER BY e.token_number ASC, e.created_at ASC
          `);
          return {
            rows: visits,
            close: closeRow,
            billingActive: Boolean(flags?.billing),
            cashOuts: await cashOutsOfDay(tx, ctx.clinicId, targetDate),
            config: await clinicSettings(tx, ctx.clinicId, manifest.id, settings),
            fees: await doctorFees(tx, ctx.clinicId),
          };
        },
      );
      const defaultFeePaise = config.default_consult_fee_inr * 100;

      let cashPaise = 0;
      let upiPaise = 0;
      let pendingPaise = 0;
      let cashCount = 0;
      let upiCount = 0;
      let unpaidCount = 0;
      const closedAt = close?.closed_at ?? null;

      const entries: Array<{
        entry_id: string;
        encounter_id: string;
        patient_id: string;
        patient_name: string;
        patient_phone: string;
        token_number: number;
        fee_status: 'cash' | 'upi';
        amount_paise: number;
        upi_reference: string | null;
        receipt_number: string | null;
        note: string | null;
        recorded_at: string;
        closed_at: string | null;
      }> = [];

      const unpaid: Array<{
        encounter_id: string;
        patient_id: string;
        patient_name: string;
        patient_phone: string;
        token_number: number;
        encounter_status: string;
        expected_amount_paise: number;
        note: string | null;
        created_at: string;
      }> = [];

      for (const row of rows) {
        const paid = row.fee_status === 'cash' || row.fee_status === 'upi';
        // Paid on another day: it belongs to that day's totals, not this one's.
        if (paid && !row.paid_this_day) continue;
        if (row.fee_status === 'cash') {
          const amt = row.amount_paise ?? 0;
          cashPaise += amt;
          cashCount += 1;
          entries.push({
            entry_id: row.entry_id ?? row.encounter_id,
            encounter_id: row.encounter_id,
            patient_id: row.patient_id,
            patient_name: row.patient_name,
            patient_phone: row.patient_phone,
            token_number: row.token_number,
            fee_status: 'cash',
            amount_paise: amt,
            upi_reference: row.upi_reference,
            receipt_number: row.receipt_number,
            note: row.note,
            recorded_at: row.recorded_at ?? row.encounter_created_at,
            closed_at: closedAt,
          });
        } else if (row.fee_status === 'upi') {
          const amt = row.amount_paise ?? 0;
          upiPaise += amt;
          upiCount += 1;
          entries.push({
            entry_id: row.entry_id ?? row.encounter_id,
            encounter_id: row.encounter_id,
            patient_id: row.patient_id,
            patient_name: row.patient_name,
            patient_phone: row.patient_phone,
            token_number: row.token_number,
            fee_status: 'upi',
            amount_paise: amt,
            upi_reference: row.upi_reference,
            receipt_number: row.receipt_number,
            note: row.note,
            recorded_at: row.recorded_at ?? row.encounter_created_at,
            closed_at: closedAt,
          });
        } else if (row.visit_this_day && !row.billed && !billingActive) {
          const ownFee = row.doctor_id ? fees[row.doctor_id] : undefined;
          const expected =
            row.amount_paise ?? (ownFee === undefined ? defaultFeePaise : ownFee * 100);
          pendingPaise += expected;
          unpaidCount += 1;
          unpaid.push({
            encounter_id: row.encounter_id,
            patient_id: row.patient_id,
            patient_name: row.patient_name,
            patient_phone: row.patient_phone,
            token_number: row.token_number,
            encounter_status: row.encounter_status,
            expected_amount_paise: expected,
            note: row.note,
            created_at: row.encounter_created_at,
          });
        }
      }

      entries.sort((a, b) => b.recorded_at.localeCompare(a.recorded_at));

      return c.json({
        ok: true,
        date: targetDate,
        default_fee_paise: defaultFeePaise,
        totals: {
          total_paise: cashPaise + upiPaise,
          cash_paise: cashPaise,
          upi_paise: upiPaise,
          pending_paise: pendingPaise,
          paid_count: cashCount + upiCount,
          cash_count: cashCount,
          upi_count: upiCount,
          unpaid_count: unpaidCount,
        },
        entries,
        unpaid,
        cash_outs: cashOuts,
        cash_paid_out_paise: cashPaidOutPaise(cashOuts),
        day_closed: closedAt !== null,
        closed_at: closedAt,
        day_close: close ? dayCloseDto(close) : null,
        can_reopen_day: c.get('role') === 'owner',
        billing_active: billingActive,
      });
    });

    r.post(
      '/entries',
      requireFrontDesk('owner', 'receptionist', 'nurse', 'doctor'),
      checkMeter(manifest, 'entries_recorded'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

        const body = RecordFeeInputSchema.safeParse(await c.req.json().catch(() => null));
        if (!body.success) return c.json({ error: 'invalid_body' }, 400);

        const run = clinicTx(c, async (tx) => {
          const [enc] = await tx.execute<EncounterLookupRow>(sql`
            SELECT id, patient_id
              FROM encounters
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${body.data.encounter_id}::uuid
             LIMIT 1
          `);
          if (!enc) return { error: 'encounter_not_found' };

          await lockVisitFee(tx, enc.id);
          if (body.data.seen_status) {
            const [now] = await tx.execute<{ fee_status: FeeStatus }>(sql`
              SELECT fee_status
                FROM dk_fee_tally_entries
               WHERE clinic_id = ${ctx.clinicId}::uuid
                 AND encounter_id = ${enc.id}::uuid
            `);
            if ((now?.fee_status ?? 'due') !== body.data.seen_status) {
              return { error: 'fee_changed' };
            }
          }

          const entry = await upsertFeeTallyEntry(tx, {
            clinicId: ctx.clinicId,
            encounterId: enc.id,
            patientId: enc.patient_id,
            actorUserId: ctx.userId,
            feeStatus: body.data.fee_status,
            amountPaise: body.data.amount_paise,
            upiReference: body.data.upi_reference ?? null,
            note: body.data.note ?? null,
          });
          return { error: null, entry };
        });

        const outcome = await orRefusal(run);
        if ('entry' in outcome) return c.json({ ok: true, entry: outcome.entry }, 201);
        return c.json(
          { error: outcome.error },
          outcome.error === 'encounter_not_found' ? 404 : 409,
        );
      },
    );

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
        const [cash] = await tx.execute<{ received: string }>(sql`
          SELECT coalesce(sum(amount_paise), 0) AS received
            FROM dk_fee_tally_entries
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND fee_status = 'cash'
             AND (recorded_at AT TIME ZONE 'Asia/Kolkata')::date = ${date}::date
        `);
        const received = Number(cash?.received ?? 0);
        const paidOut = cashPaidOutPaise(await cashOutsOfDay(tx, ctx.clinicId, date));
        const net = received - paidOut;
        if (net !== body.data.seen_cash_paise) return { error: 'day_changed' };
        const expected = opening + net;
        const difference = counted - expected;
        const note = body.data.note || null;
        if (difference !== 0 && !note) {
          return { error: 'note_required', difference_paise: difference };
        }

        const [close] = await tx.execute<DayCloseRow>(sql`
          INSERT INTO dk_fee_tally_day_closes (
            clinic_id, business_date, opening_cash_paise, cash_received_paise, cash_paid_out_paise,
            expected_cash_paise, counted_cash_paise, difference_paise, note, closed_by
          )
          VALUES (
            ${ctx.clinicId}::uuid, ${date}::date, ${opening}, ${received}, ${paidOut},
            ${expected}, ${counted}, ${difference}, ${note}, ${ctx.userId}::uuid
          )
          RETURNING ${DAY_CLOSE_COLUMNS}
        `);
        if (!close) throw new Error('failed_to_close_day');

        // The note is free text, so it stays out of the audit log (ids and numbers only).
        await tx.execute(sql`
          INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
          VALUES (
            ${ctx.clinicId}::uuid, ${ctx.userId}::uuid, 'day_close.completed', 'fee_tally_day_close',
            ${close.id}::uuid,
            ${JSON.stringify({
              date,
              opening_cash_paise: opening,
              cash_received_paise: received,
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
          UPDATE dk_fee_tally_day_closes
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
            ${ctx.clinicId}::uuid, ${ctx.userId}::uuid, 'day_close.reopened', 'fee_tally_day_close',
            ${row.id}::uuid, ${JSON.stringify({ date: body.data.date })}::text::jsonb
          )
        `);
        return true;
      });
      if (!reopened) return c.json({ error: 'day_not_closed' }, 409);
      return c.json({ ok: true, date: body.data.date });
    });
  });
}

export const api: DockApi = {
  ...createFeeTallyApi(),
  capabilities: { 'payments.record': visitPayments },
};

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = {
  'encounter.created': async () => {
    // `/summary` reads `encounters` + `dk_fee_tally_entries` live in the clinic's patient DB,
    // so new walk-in check-ins appear immediately in the Unpaid list without duplicating PHI.
  },
  'invoice.paid': async () => {
    // Read live from event_outbox instead: `/summary` and dk_fee_tally_check_entry() (0002) leave
    // out a visit that billing has published a payment for.
  },
};
