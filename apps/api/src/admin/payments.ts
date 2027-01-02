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
import { asc, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { billsOf } from '../bills';
import { writeAudit } from './audit';
import { paymentList } from './payment-list';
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
  /** The start date in use, if an earlier one was replaced by it. */
  schedule_from: string | null;
  /** Left unpaid under an earlier start date. Not part of the dues. */
  unpaid_before_paise: number;
}

export interface Subscription {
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

type Paid = Pick<Payment, 'paid_on' | 'amount_paise'>;

/**
 * The schedules a clinic has had, oldest first. Saving a different start date begins a new one.
 * `versions` = the versions that have been in force, oldest first.
 */
function schedules(versions: readonly ClinicDeal[]): ClinicDeal[][] {
  const out: ClinicDeal[][] = [];
  for (const v of versions) {
    const last = out.at(-1);
    if (last && last[0]?.starts_on === v.starts_on) last.push(v);
    else out.push([v]);
  }
  return out;
}

/**
 * Each billing period is paid in advance: the first on the day the deal starts (or the day after
 * the trial), then once a period. A day is charged by the newest deal version that had started by
 * then, so a later change never alters what was already due. The setup fee is charged once.
 * Payments cover the oldest charge first.
 *
 * A new start date begins a new schedule. The earlier one is charged only for days before the new
 * date, and only money paid before that date goes to it; what is left over is carried forward.
 * What stayed unpaid there is not added to the new dues (the old date may have been wrong) and is
 * reported on its own. Until the new date arrives, the earlier charges are due as usual.
 *
 * `versions` = every version of one clinic's deal, newest first.
 */
export function accountFor(
  versions: readonly ClinicDeal[],
  subscription: Subscription | undefined,
  payments: readonly Paid[],
  today: string = istToday(),
): Account {
  const total = payments.reduce((sum, p) => sum + p.amount_paise, 0);
  const account: Account = {
    next_due_on: null,
    next_due_paise: 0,
    overdue_paise: 0,
    overdue_since: null,
    credit_paise: total,
    schedule_from: null,
    unpaid_before_paise: 0,
  };
  const day = (v: ClinicDeal) => istToday(new Date(v.effective_from));
  const inForce = (list: readonly ClinicDeal[], on: string) =>
    [...list].reverse().find((v) => day(v) <= on) ?? list[0];
  // Oldest first, without versions that are still waiting or were replaced before they started.
  const lived = [...versions]
    .reverse()
    .filter(
      (v, i, all) =>
        day(v) <= today &&
        !all.slice(i + 1).some((later) => later.effective_from <= v.effective_from),
    );
  const all = schedules(lived);
  const current = lived.at(-1);
  if (!current || !subscription) return account;
  const { status, ends_at } = subscription;
  if (status === 'trialing' && !current.trial_ends_on) return account;
  // A clinic that has stopped is charged up to its last day, and not at all if none is recorded.
  if (status === 'cancelled' && !ends_at) return account;
  const lastDay = ends_at ? istToday(new Date(ends_at)) : null;
  if (all.length > 1) account.schedule_from = current.starts_on;

  let used = 0;
  let setupCharged = false;
  for (const [index, schedule] of all.entries()) {
    const terms = schedule.at(-1) ?? current;
    // Where a later schedule takes over; none for the one in use.
    const cutoff = all
      .slice(index + 1)
      .map((later) => later[0]?.starts_on ?? current.starts_on)
      .sort()[0];
    const money = payments
      .filter((p) => !cutoff || p.paid_on < cutoff)
      .reduce((sum, p) => sum + p.amount_paise, 0);
    const anchor =
      terms.trial_ends_on && terms.trial_ends_on >= terms.starts_on
        ? addDays(terms.trial_ends_on, 1)
        : terms.starts_on;

    let months = 0;
    // The cap only matters for a deal that costs nothing, which never has an unpaid day.
    for (let i = 0; i < 600; i += 1) {
      const due = addMonths(anchor, months);
      if ((lastDay && due >= lastDay) || (cutoff && due >= cutoff)) break;
      const deal = inForce(schedule, due) ?? terms;
      let amount = dealPeriodPaise(deal, due);
      if (i === 0 && !setupCharged) {
        amount += terms.setup_fee_paise;
        setupCharged = true;
      }
      const covered = Math.min(money - used, amount);
      used += covered;
      const open = amount - covered;
      if (open > 0 && cutoff && cutoff <= today) {
        account.unpaid_before_paise += open;
      } else if (open > 0 && due < today) {
        account.overdue_paise += open;
        account.overdue_since ??= due;
      } else if (open > 0) {
        account.next_due_on ??= due;
        if (account.next_due_on === due) account.next_due_paise = open;
        if (!cutoff) break;
      }
      months += MONTHS_IN_PERIOD[deal.billing_period];
    }
  }
  account.credit_paise = total - used;
  return account;
}

export type Payment = typeof clinicPayments.$inferSelect;

/** The payments that count: neither reversed nor a reversal. */
export function countedPayments(rows: readonly Payment[]): Payment[] {
  const reversed = new Set(rows.map((p) => p.reverses_id));
  return rows.filter((p) => p.reverses_id === null && !reversed.has(p.id));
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
      countedPayments(payments.get(clinic.id) ?? []),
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

export async function lockClinic(tx: Tx, clinicId: string) {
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

  r.get('/api/admin/payments/all', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const list = await withUser(needControlDb(c), { userId }, (tx) => paymentList(tx));
      return c.json({ ok: true, ...list });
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
        const bills = new Map((await billsOf(tx, clinicId.data)).map((b) => [b.payment_id, b]));
        return {
          account,
          payments: payments.map((p) => {
            const bill = bills.get(p.id);
            return {
              ...p,
              reversed: reversed.has(p.id),
              bill: bill
                ? {
                    number: bill.number,
                    mail: bill.mail,
                    mail_tries: bill.mail_tries,
                    mailed_at: bill.mailed_at,
                    /** AnAtom's details are missing, so the bill is not finished and not sent. */
                    no_details: bill.seller === null,
                  }
                : null,
            };
          }),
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

  // The bill once more by email. The job sends it within a minute or two.
  r.post('/api/admin/clinics/:id/payments/:paymentId/bill-email', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.safeParse(c.req.param('id'));
      const paymentId = UuidSchema.safeParse(c.req.param('paymentId'));
      if (!clinicId.success || !paymentId.success) {
        return fail(c, 400, 'VALIDATION_ERROR', 'Invalid clinic or payment id');
      }
      const result = await withUser(needControlDb(c), { userId }, async (tx) => {
        const bill = (await billsOf(tx, clinicId.data)).find(
          (b) => b.payment_id === paymentId.data,
        );
        if (!bill) return 'not_found' as const;
        const [row] = await tx.execute<{ yes: boolean }>(
          sql`SELECT app.bill_mail_again(${paymentId.data}::uuid) AS yes`,
        );
        if (!row?.yes) return 'wait' as const;
        await writeAudit(tx, {
          actorId: userId,
          action: 'payment.bill_sent_again',
          target: `clinic:${clinicId.data}`,
          before: null,
          after: { number: bill.number },
          details: { payment_id: paymentId.data },
        });
        return 'done' as const;
      });
      if (result === 'not_found') return fail(c, 404, 'NOT_FOUND', 'Bill not found');
      if (result === 'wait') {
        return fail(c, 409, 'WAIT', 'This bill is on its way already. Look again in two minutes.');
      }
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
