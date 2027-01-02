// Payments that clinics make themselves (T-180): what is owed, and what the payment company says.
import type { Db } from '@clinic-os/db/client';
import type { ClinicDeal } from '@clinic-os/db/deals';
import type { clinicOnlinePayments } from '@clinic-os/db/schema';
import type { AutopayProvider, PaymentState } from '@clinic-os/station/autopay';
import { sql } from 'drizzle-orm';
import { accountFor, type Subscription } from './admin/payments';

export type OnlinePayment = typeof clinicOnlinePayments.$inferSelect;

export interface OwnAccount {
  deals: ClinicDeal[];
  subscription: Subscription | null;
  payments: { paid_on: string; amount_paise: number }[];
  under_way_paise: number;
}

/** What to pay now: everything overdue, or else what falls due next. null = nothing to pay. */
export function amountToPay(account: OwnAccount, today: string) {
  const payments = account.under_way_paise
    ? [...account.payments, { paid_on: today, amount_paise: account.under_way_paise }]
    : account.payments;
  const owes = accountFor(account.deals, account.subscription ?? undefined, payments, today);
  const late = owes.overdue_paise > 0;
  const amount_paise = late ? owes.overdue_paise : owes.next_due_paise;
  // The payment company takes nothing under one rupee.
  if (amount_paise < 100) return null;
  return { amount_paise, due_on: late ? owes.overdue_since : owes.next_due_on, late };
}

/**
 * What opens a new clinic. Usually the same. A deal that starts later has nothing due yet under it, so
 * the newest one is then taken as it will be: otherwise there would be nothing to pay, and no way in.
 */
export function firstToPay(account: OwnAccount, today: string) {
  const due = amountToPay(account, today);
  const newest = account.deals[0];
  if (due || !newest) return due;
  const effective_from = `${today}T00:00:00+05:30`;
  return amountToPay({ ...account, deals: [{ ...newest, effective_from }] }, today);
}

export const savePayment = (db: Db, id: string, p: PaymentState) =>
  db.execute(
    sql`SELECT app.online_payment_result(${id}::uuid, ${p.status}, ${p.amountPaise}, ${p.paidOn}::date, ${p.reference})`,
  );

export const isWith = (provider: AutopayProvider, p: Pick<OnlinePayment, 'provider' | 'live'>) =>
  p.provider === provider.id && p.live === provider.live;

/** Asks the company about one payment and writes the answer. Throws if it can't be reached. */
export async function syncPayment(db: Db, provider: AutopayProvider, payment: OnlinePayment) {
  if (!isWith(provider, payment)) return;
  const known = await provider.getPayment(payment.id);
  if (known) await savePayment(db, payment.id, known);
}

export async function syncPaymentById(db: Db, provider: AutopayProvider, id: string) {
  const [row] = await db.execute<{ payment: OnlinePayment | null }>(
    sql`SELECT app.online_payment_by_id(${id}::uuid) AS payment`,
  );
  if (row?.payment) await syncPayment(db, provider, row.payment);
}

export async function openPayments(db: Db): Promise<OnlinePayment[]> {
  const [row] = await db.execute<{ open: OnlinePayment[] }>(
    sql`SELECT app.online_payments_open() AS open`,
  );
  return row?.open ?? [];
}
