// What each clinic pays AnAtom (T-073). Payments are only ever added: a wrong entry is reversed.
// What is due is worked out from the clinic's deal (T-094), never stored.
import { withUser, type Tx } from '@clinic-os/db/client';
import { dealPeriodPaise, istToday, MONTHS_IN_PERIOD, type ClinicDeal } from '@clinic-os/db/deals';
import {
  clinicDeals,
  clinicPayments,
  clinics,
  clinicSubscriptions,
  PAYMENT_METHODS,
} from '@clinic-os/db/schema';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { asc, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from './audit';
import { fail, handleError, needControlDb, UuidSchema, type AdminRouter } from './shared';

/** "Due soon" means within this many days, today included. */
export const SOON_DAYS = 7;

export interface Account {
  /** First day on or after today with something left to pay. */
  next_due_on: string | null;
  next_due_paise: number;
  /** Left to pay on days before today. */
  overdue_paise: number;
  overdue_since: string | null;
  /** Paid beyond everything that has fallen due up to the next due day. */
  credit_paise: number;
}

interface Subscription {
  status: string;
  ends_at: string | null;
}

function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The same day of a later month, or that month's last day if it is shorter. */
export function addMonths(day: string, months: number): string {
  const [y = 0, m = 1, d = 1] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

/**
 * Each billing period is paid in advance: the first on the day the deal starts (or the day after
 * the trial), then once a period. A day is charged by the newest deal version that had started by
 * then, so a later change never alters what was already due. Only versions with today's start date
 * count: saving a different start date restarts the schedule from it. The setup fee goes with the
 * first charge. Payments cover the oldest charge first.
 *
 * `versions` = every version of one clinic's deal, newest first.
 */
export function accountFor(
  versions: readonly ClinicDeal[],
  subscription: Subscription | undefined,
  paidPaise: number,
  today: string = istToday(),
): Account {
  const account: Account = {
    next_due_on: null,
    next_due_paise: 0,
    overdue_paise: 0,
    overdue_since: null,
    credit_paise: paidPaise,
  };
  const inForce = (list: readonly ClinicDeal[], day: string) =>
    list.find((v) => istToday(new Date(v.effective_from)) <= day) ?? list.at(-1);
  const current = inForce(versions, today);
  if (!current || !subscription) return account;
  const { status, ends_at } = subscription;
  if (status === 'trialing' && !current.trial_ends_on) return account;
  // A clinic that has stopped is charged up to its last day, and not at all if none is recorded.
  if (status === 'cancelled' && !ends_at) return account;
  const lastDay = ends_at ? istToday(new Date(ends_at)) : null;

  const anchor =
    current.trial_ends_on && current.trial_ends_on >= current.starts_on
      ? addDays(current.trial_ends_on, 1)
      : current.starts_on;

  const sameStart = versions.filter((v) => v.starts_on === current.starts_on);
  let left = paidPaise;
  let months = 0;
  // The cap only matters for a deal that costs nothing, which never has an unpaid day.
  for (let i = 0; i < 600; i += 1) {
    const due = addMonths(anchor, months);
    if (lastDay && due >= lastDay) break;
    const deal = inForce(sameStart, due) ?? current;
    const amount = dealPeriodPaise(deal, due) + (i === 0 ? current.setup_fee_paise : 0);
    const covered = Math.min(left, amount);
    left -= covered;
    const open = amount - covered;
    if (open > 0 && due < today) {
      account.overdue_paise += open;
      account.overdue_since ??= due;
    } else if (open > 0) {
      account.next_due_on = due;
      account.next_due_paise = open;
      break;
    }
    months += MONTHS_IN_PERIOD[deal.billing_period];
  }
  account.credit_paise = left;
  return account;
}

export type Payment = typeof clinicPayments.$inferSelect;

/** Money that counts: neither reversed nor a reversal. */
export function paidTotal(rows: readonly Payment[]): number {
  const reversed = new Set(rows.map((p) => p.reverses_id));
  return rows
    .filter((p) => p.reverses_id === null && !reversed.has(p.id))
    .reduce((sum, p) => sum + p.amount_paise, 0);
}

function groupByClinic<T extends { clinic_id: string }>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(row.clinic_id);
    if (list) list.push(row);
    else out.set(row.clinic_id, [row]);
  }
  return out;
}

/** Every clinic with its account, the ones that owe the most urgently first. Super Admin only. */
export async function clinicAccounts(tx: Tx, today: string = istToday()) {
  const clinicRows = await tx
    .select({ id: clinics.id, name: clinics.name, city: clinics.city })
    .from(clinics)
    .orderBy(asc(clinics.name));
  const versions = groupByClinic(
    await tx.select().from(clinicDeals).orderBy(desc(clinicDeals.version)),
  );
  const payments = groupByClinic(await tx.select().from(clinicPayments));
  // Oldest first, so the latest subscription of a clinic is the one that stays in the map.
  const subs = new Map(
    (await tx.select().from(clinicSubscriptions).orderBy(asc(clinicSubscriptions.created_at))).map(
      (s) => [s.clinic_id, s],
    ),
  );
  const soonBy = addDays(today, SOON_DAYS - 1);

  const rows = clinicRows.map((clinic) => {
    const deals = versions.get(clinic.id) ?? [];
    const current = deals.find((d) => istToday(new Date(d.effective_from)) <= today);
    const account = accountFor(
      deals,
      subs.get(clinic.id),
      paidTotal(payments.get(clinic.id) ?? []),
      today,
    );
    return {
      clinic_id: clinic.id,
      clinic_name: clinic.name,
      clinic_city: clinic.city,
      status: subs.get(clinic.id)?.status ?? null,
      billing_period: current?.billing_period ?? null,
      period_paise: current ? dealPeriodPaise(current, today) : 0,
      due_soon: account.next_due_on !== null && account.next_due_on <= soonBy,
      ...account,
    };
  });
  const urgency = (r: (typeof rows)[number]) => r.overdue_since ?? `~${r.next_due_on ?? '~'}`;
  return rows.sort((a, b) => urgency(a).localeCompare(urgency(b)));
}

const Text = (max: number) => z.string().trim().max(max).nullable();

const RecordSchema = z.strictObject({
  /** Made by the form, so that the same entry sent twice is saved once. */
  id: z.uuid(),
  amount_paise: z.number().int().min(1).max(1_000_000_000),
  paid_on: z.iso.date().refine((day) => day <= istToday()),
  method: z.enum(PAYMENT_METHODS),
  reference: Text(100),
  note: Text(500),
});

const ReverseSchema = z.strictObject({ reason: z.string().trim().min(1).max(500) });

/** What History keeps. The reference and the note are typed freely, so only that they exist. */
function auditValues(p: Payment) {
  return {
    amount_paise: p.amount_paise,
    paid_on: p.paid_on,
    method: p.method,
    has_reference: p.reference !== null,
    has_note: p.note !== null,
  };
}

async function lockClinic(tx: Tx, clinicId: string) {
  const [clinic] = await tx
    .select({ id: clinics.id, name: clinics.name, city: clinics.city })
    .from(clinics)
    .where(eq(clinics.id, clinicId))
    .for('update');
  return clinic;
}

export function registerPaymentsRoutes(r: AdminRouter): void {
  r.get('/api/admin/payments', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const rows = await withUser(needControlDb(c), { userId }, (tx) => clinicAccounts(tx));
      return c.json({ ok: true, clinics: rows });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/admin/clinics/:id/payments', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const data = await withUser(needControlDb(c), { userId }, async (tx) => {
        const all = await clinicAccounts(tx);
        const account = all.find((a) => a.clinic_id === clinicId.data);
        if (!account) return null;
        const payments = await tx
          .select()
          .from(clinicPayments)
          .where(eq(clinicPayments.clinic_id, clinicId.data))
          .orderBy(desc(clinicPayments.paid_on), desc(clinicPayments.created_at));
        const reversed = new Set(payments.map((p) => p.reverses_id));
        return {
          account,
          payments: payments.map((p) => ({ ...p, reversed: reversed.has(p.id) })),
        };
      });
      if (!data) return fail(c, 404, 'NOT_FOUND', 'Clinic not found');
      return c.json({ ok: true, ...data });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/admin/clinics/:id/payments', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      if (!clinicId.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic id');
      const raw: unknown = await c.req.json().catch(() => ({}));
      const input = RecordSchema.parse(raw);

      const found = await withUser(needControlDb(c), { userId }, async (tx) => {
        if (!(await lockClinic(tx, clinicId.data))) return false;
        const [payment] = await tx
          .insert(clinicPayments)
          .values({
            ...input,
            reference: input.reference || null,
            note: input.note || null,
            clinic_id: clinicId.data,
            created_by: userId,
          })
          .returning();
        if (!payment) throw new Error('payment insert returned no row');
        await writeAudit(tx, {
          actorId: userId,
          action: 'payment.recorded',
          target: `clinic:${clinicId.data}`,
          before: null,
          after: auditValues(payment),
          details: { payment_id: payment.id },
        });
        return true;
      });
      if (!found) return fail(c, 404, 'NOT_FOUND', 'Clinic not found');
      return c.json({ ok: true }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/admin/clinics/:id/payments/:paymentId/reverse', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      const paymentId = UuidSchema.safeParse(c.req.param('paymentId'));
      if (!clinicId.success || !paymentId.success) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic or payment id');
      }
      const raw: unknown = await c.req.json().catch(() => ({}));
      const { reason } = ReverseSchema.parse(raw);

      const result = await withUser(needControlDb(c), { userId }, async (tx) => {
        // The lock makes two reversals of one entry wait for each other.
        if (!(await lockClinic(tx, clinicId.data))) return 'not_found' as const;
        const rows = await tx
          .select()
          .from(clinicPayments)
          .where(eq(clinicPayments.clinic_id, clinicId.data));
        const original = rows.find((p) => p.id === paymentId.data);
        if (!original || original.reverses_id !== null) return 'not_found' as const;
        if (rows.some((p) => p.reverses_id === original.id)) return 'already' as const;

        const [reversal] = await tx
          .insert(clinicPayments)
          .values({
            clinic_id: clinicId.data,
            amount_paise: original.amount_paise,
            paid_on: original.paid_on,
            method: original.method,
            note: reason,
            reverses_id: original.id,
            created_by: userId,
          })
          .returning();
        if (!reversal) throw new Error('reversal insert returned no row');
        await writeAudit(tx, {
          actorId: userId,
          action: 'payment.reversed',
          target: `clinic:${clinicId.data}`,
          before: { ...auditValues(original), reversed: false },
          after: { ...auditValues(original), reversed: true },
          details: { payment_id: original.id, reversal_id: reversal.id },
        });
        return 'done' as const;
      });

      if (result === 'not_found') return fail(c, 404, 'NOT_FOUND', 'Payment not found');
      if (result === 'already') {
        return fail(c, 409, 'ALREADY_REVERSED', 'This payment was already reversed');
      }
      return c.json({ ok: true }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });
}
