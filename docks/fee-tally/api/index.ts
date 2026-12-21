import type { Tx } from '@clinic-os/db/client';
import {
  checkMeter,
  clinicTx,
  defineDockApi,
  publish,
  requireRole,
  sql,
  type CapabilityMap,
  type CapabilityRegistry,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import { manifest, settings } from '../manifest';
import {
  DateParamSchema,
  DayCloseInputSchema,
  makeReceiptNumber,
  RecordFeeInputSchema,
  todayIstDate,
  type FeeStatus,
} from './schemas';

export type ClinicTxForClinic = <T>(
  clinicId: string,
  fn: (tx: Tx) => Promise<T>,
) => Promise<T>;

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
  closed_at: string | null;
}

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

  const [entry] = await tx.execute<RecordedFeeEntry>(sql`
    INSERT INTO dk_fee_tally_entries (
      clinic_id,
      encounter_id,
      patient_id,
      fee_status,
      amount_paise,
      upi_reference,
      receipt_number,
      note,
      recorded_by,
      recorded_at
    )
    VALUES (
      ${params.clinicId}::uuid,
      ${params.encounterId}::uuid,
      ${params.patientId}::uuid,
      ${params.feeStatus},
      ${params.amountPaise},
      ${upiRef},
      ${receiptNumber},
      ${note},
      coalesce(${params.actorUserId}::uuid, app.current_user_id(), ${params.clinicId}::uuid),
      now()
    )
    ON CONFLICT (clinic_id, encounter_id) DO UPDATE
      SET fee_status = EXCLUDED.fee_status,
          amount_paise = EXCLUDED.amount_paise,
          upi_reference = EXCLUDED.upi_reference,
          receipt_number = coalesce(dk_fee_tally_entries.receipt_number, EXCLUDED.receipt_number),
          note = coalesce(EXCLUDED.note, dk_fee_tally_entries.note),
          recorded_by = EXCLUDED.recorded_by,
          recorded_at = now()
    RETURNING id, clinic_id, encounter_id, patient_id, fee_status, amount_paise,
              upi_reference, receipt_number, note, recorded_at::text, closed_at::text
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

/**
 * Port 5 capability provider (`payments.record`): called by `reception-queue` at check-in or fee
 * toggle without any cross-dock import.
 */
export function createPaymentsRecordCapability(
  runClinicTx: ClinicTxForClinic,
): CapabilityMap['payments.record'] {
  return async (input) => {
    const entry = await runClinicTx(input.clinicId, (tx) =>
      upsertFeeTallyEntry(tx, {
        clinicId: input.clinicId,
        encounterId: input.encounterId,
        patientId: input.patientId,
        actorUserId: null,
        feeStatus: input.method,
        amountPaise: Math.max(0, Math.round(input.amountPaise)),
      }),
    );
    return {
      recorded: true,
      ...(entry.receipt_number ? { receiptId: entry.receipt_number } : {}),
    };
  };
}

/** Registers `payments.record` on a Dock SDK `CapabilityRegistry`. */
export function registerFeeTallyCapabilities(
  registry: CapabilityRegistry,
  runClinicTx: ClinicTxForClinic,
): void {
  registry.provide(manifest.id, 'payments.record', createPaymentsRecordCapability(runClinicTx));
}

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
  closed_at: string | null;
  encounter_created_at: string;
}

export function createFeeTallyApi() {
  const defaultSettings = settings.parse({});
  const defaultFeePaise = defaultSettings.default_consult_fee_inr * 100;

  return defineDockApi(manifest, (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    r.get(
      '/summary',
      requireRole('owner', 'receptionist', 'doctor', 'nurse'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

        const rawDate = c.req.query('date');
        const dateStr = rawDate ? DateParamSchema.safeParse(rawDate) : null;
        if (dateStr && !dateStr.success) {
          return c.json({ error: 'invalid_date' }, 400);
        }
        const targetDate = dateStr ? dateStr.data : todayIstDate();

        const rows = await clinicTx(c, (tx) =>
          tx.execute<DaySummaryEntryRow>(sql`
            SELECT f.id AS entry_id,
                   e.id AS encounter_id,
                   e.patient_id,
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
                   f.closed_at::text AS closed_at,
                   e.created_at::text AS encounter_created_at
              FROM encounters e
              JOIN patients p
                ON p.clinic_id = e.clinic_id
               AND p.id = e.patient_id
              LEFT JOIN dk_fee_tally_entries f
                ON f.clinic_id = e.clinic_id
               AND f.encounter_id = e.id
             WHERE e.clinic_id = ${ctx.clinicId}::uuid
               AND e.status <> 'cancelled'
               AND (
                 (e.created_at AT TIME ZONE 'Asia/Kolkata')::date = ${targetDate}::date
                 OR (f.recorded_at IS NOT NULL AND (f.recorded_at AT TIME ZONE 'Asia/Kolkata')::date = ${targetDate}::date)
               )
             ORDER BY e.token_number ASC, e.created_at ASC
          `),
        );

        let cashPaise = 0;
        let upiPaise = 0;
        let pendingPaise = 0;
        let cashCount = 0;
        let upiCount = 0;
        let unpaidCount = 0;
        let closedAt: string | null = null;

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
          if (row.closed_at && (!closedAt || row.closed_at > closedAt)) {
            closedAt = row.closed_at;
          }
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
              closed_at: row.closed_at,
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
              closed_at: row.closed_at,
            });
          } else {
            const expected = row.amount_paise ?? defaultFeePaise;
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
          day_closed: entries.length > 0 && entries.every((e) => e.closed_at !== null),
          closed_at: closedAt,
        });
      },
    );

    r.post(
      '/entries',
      requireRole('owner', 'receptionist', 'nurse', 'doctor'),
      checkMeter(manifest, 'entries_recorded'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

        const body = RecordFeeInputSchema.safeParse(await c.req.json().catch(() => null));
        if (!body.success) return c.json({ error: 'invalid_body' }, 400);

        const result = await clinicTx(c, async (tx) => {
          const [enc] = await tx.execute<EncounterLookupRow>(sql`
            SELECT id, patient_id
              FROM encounters
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${body.data.encounter_id}::uuid
             LIMIT 1
          `);
          if (!enc) return null;

          return upsertFeeTallyEntry(tx, {
            clinicId: ctx.clinicId,
            encounterId: enc.id,
            patientId: enc.patient_id,
            actorUserId: ctx.userId,
            feeStatus: body.data.fee_status,
            amountPaise: body.data.amount_paise,
            upiReference: body.data.upi_reference ?? null,
            note: body.data.note ?? null,
          });
        });

        if (!result) return c.json({ error: 'encounter_not_found' }, 404);
        return c.json({ ok: true, entry: result }, 201);
      },
    );

    r.post('/day-close', requireRole('owner', 'receptionist'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const raw: unknown = await c.req.json().catch(() => ({}));
      const body = DayCloseInputSchema.safeParse(raw);
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);
      const targetDate = body.data.date ?? todayIstDate();

      const summary = await clinicTx(c, async (tx) => {
        await tx.execute(sql`
          UPDATE dk_fee_tally_entries
             SET closed_at = now(),
                 closed_by = ${ctx.userId}::uuid
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND (recorded_at AT TIME ZONE 'Asia/Kolkata')::date = ${targetDate}::date
             AND closed_at IS NULL
        `);

        const [agg] = await tx.execute<{
          cash_paise: number;
          upi_paise: number;
          pending_paise: number;
          closed_at: string | null;
        }>(sql`
          SELECT coalesce(sum(CASE WHEN fee_status = 'cash' THEN amount_paise ELSE 0 END), 0)::int AS cash_paise,
                 coalesce(sum(CASE WHEN fee_status = 'upi' THEN amount_paise ELSE 0 END), 0)::int AS upi_paise,
                 coalesce(sum(CASE WHEN fee_status = 'due' THEN amount_paise ELSE 0 END), 0)::int AS pending_paise,
                 max(closed_at)::text AS closed_at
            FROM dk_fee_tally_entries
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND (recorded_at AT TIME ZONE 'Asia/Kolkata')::date = ${targetDate}::date
        `);

        const cashPaise = agg?.cash_paise ?? 0;
        const upiPaise = agg?.upi_paise ?? 0;
        const pendingPaise = agg?.pending_paise ?? 0;

        await tx.execute(sql`
          INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
          VALUES (
            ${ctx.clinicId}::uuid,
            ${ctx.userId}::uuid,
            'day_close.completed',
            'clinic',
            ${ctx.clinicId}::uuid,
            ${JSON.stringify({
              date: targetDate,
              total_paise: cashPaise + upiPaise,
              cash_paise: cashPaise,
              upi_paise: upiPaise,
              pending_paise: pendingPaise,
            })}::text::jsonb
          )
        `);

        return {
          date: targetDate,
          closed_at: agg?.closed_at ?? new Date().toISOString(),
          totals: {
            total_paise: cashPaise + upiPaise,
            cash_paise: cashPaise,
            upi_paise: upiPaise,
            pending_paise: pendingPaise,
          },
        };
      });

      return c.json({ ok: true, ...summary });
    });
  });
}

export const api = createFeeTallyApi();

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = {
  'encounter.created': async () => {
    // `/summary` reads `encounters` + `dk_fee_tally_entries` live in the clinic's patient DB,
    // so new walk-in check-ins appear immediately in the Unpaid list without duplicating PHI.
  },
};
