import type { Tx } from '@clinic-os/db/client';
import { sql } from '@clinic-os/dock-sdk/server';

/* Money that is easy to lose from view (T-142): visits nobody billed, and bills left due earlier. */

/** The clinic's day a visit was made on. */
const visitDay = sql`(e.created_at AT TIME ZONE 'Asia/Kolkata')::date`;

/** Visit `e` took place, and has no bill and no Fee Tally payment. */
const unbilled = sql`
  e.status NOT IN ('cancelled', 'skipped')
  AND NOT EXISTS (SELECT 1 FROM dk_billing_invoices i
                   WHERE i.clinic_id = e.clinic_id AND i.encounter_id = e.id)
  AND NOT EXISTS (SELECT 1 FROM event_outbox o
                   WHERE o.clinic_id = e.clinic_id AND o.type = 'invoice.paid'
                     AND o.idempotency_key LIKE 'fee-tally:%'
                     AND o.payload ->> 'encounter_id' = e.id::text)`;

export interface UnbilledVisitRow {
  [key: string]: unknown;
  encounter_id: string;
  patient_id: string;
  patient_code: string;
  patient_name: string;
  doctor_id: string | null;
  token_number: number;
}

/**
 * The day's visits that have no bill and no Fee Tally payment, for example from before Billing was
 * switched on. What they owe is not known here, so staff make the bill, or leave a free visit alone.
 */
export async function unbilledVisits(
  tx: Tx,
  clinicId: string,
  date: string,
): Promise<UnbilledVisitRow[]> {
  return tx.execute<UnbilledVisitRow>(sql`
    SELECT e.id AS encounter_id,
           e.patient_id,
           p.patient_code,
           p.full_name AS patient_name,
           e.doctor_id,
           e.token_number
      FROM encounters e
      JOIN patients p ON p.clinic_id = e.clinic_id AND p.id = e.patient_id
     WHERE e.clinic_id = ${clinicId}::uuid
       AND e.created_at >= ${date}::date::timestamp AT TIME ZONE 'Asia/Kolkata'
       AND e.created_at < (${date}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'
       AND ${unbilled}
     ORDER BY e.created_at
  `);
}

export interface EarlierDueRow {
  [key: string]: unknown;
  date: string;
  bills: number;
  due_paise: number;
}

/** Earlier days with bills still due, newest first. */
export async function earlierDueDays(
  tx: Tx,
  clinicId: string,
  before: string,
): Promise<EarlierDueRow[]> {
  const rows = await tx.execute<EarlierDueRow & { due_paise: string }>(sql`
    SELECT invoice_date::text AS date, count(*)::int AS bills,
           sum(total_paise - paid_paise) AS due_paise
      FROM dk_billing_invoices
     WHERE clinic_id = ${clinicId}::uuid
       AND status IN ('due', 'part_paid')
       AND invoice_date < ${before}::date
     GROUP BY invoice_date
     ORDER BY invoice_date DESC
  `);
  return rows.map((r) => ({ ...r, due_paise: Number(r.due_paise) }));
}

export interface EarlierUnbilledRow {
  [key: string]: unknown;
  date: string;
  visits: number;
}

/** Days of the last month before `before` with visits that nobody billed, newest first. */
export async function earlierUnbilledDays(
  tx: Tx,
  clinicId: string,
  before: string,
): Promise<EarlierUnbilledRow[]> {
  return tx.execute<EarlierUnbilledRow>(sql`
    SELECT ${visitDay}::text AS date, count(*)::int AS visits
      FROM encounters e
     WHERE e.clinic_id = ${clinicId}::uuid
       AND e.created_at >= (${before}::date - 30)::timestamp AT TIME ZONE 'Asia/Kolkata'
       AND e.created_at < ${before}::date::timestamp AT TIME ZONE 'Asia/Kolkata'
       AND ${unbilled}
     GROUP BY 1
     ORDER BY 1 DESC
  `);
}
