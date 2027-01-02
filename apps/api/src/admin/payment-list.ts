// Every payment that clinics owe, started or made, in one list for the admin (T-189). Paid means that
// it is in the ledger: the payment company confirmed it, or a Super Admin recorded it by hand.
import type { Tx } from '@clinic-os/db/client';
import { istToday } from '@clinic-os/db/deals';
import {
  clinicAutopayCharges,
  clinicAutopays,
  clinicOnlinePayments,
  clinicPayments,
} from '@clinic-os/db/schema';
import { eq, inArray } from 'drizzle-orm';
import { clinicsWaiting } from '../agreements';
import { clinicAccounts, type Payment } from './payments';

export type PaymentStatus =
  /** In the ledger. */
  | 'paid'
  /** Was in the ledger, and a Super Admin reversed it. */
  | 'reversed'
  /** Its day has passed. */
  | 'late'
  /** Its day is still to come. */
  | 'due'
  /** The clinic opened the payment page, and no money came in. */
  | 'started'
  /** The same, and that page can't be paid any more. */
  | 'not_finished'
  /** Autopay tried and did not get it. */
  | 'failed';

export interface PaymentRow {
  id: string;
  clinic_id: string;
  clinic_name: string;
  status: PaymentStatus;
  amount_paise: number;
  /** Paid on, due on, late since, or started on. */
  on: string;
  method: Payment['method'] | null;
  reference: string | null;
  /** No money moved. */
  practice: boolean;
  /** The day the clinic last opened the payment page for this, without paying. */
  started_on: string | null;
  /** The clinic is closed until this is paid. */
  closed: boolean;
}

const dayOf = (at: string) => istToday(new Date(at));

/** Not paid first, the longest wait on top. Then everything else, newest first. Super Admin only. */
export async function paymentList(tx: Tx, today: string = istToday()) {
  const accounts = await clinicAccounts(tx, today);
  const waiting = await clinicsWaiting(tx);
  const ledger = await tx.select().from(clinicPayments);
  const online = await tx.select().from(clinicOnlinePayments);
  const charges = await tx
    .select({ charge: clinicAutopayCharges, live: clinicAutopays.live })
    .from(clinicAutopayCharges)
    .innerJoin(clinicAutopays, eq(clinicAutopays.id, clinicAutopayCharges.autopay_id))
    .where(inArray(clinicAutopayCharges.status, ['paid', 'failed']));

  const names = new Map(accounts.map((a) => [a.clinic_id, a.clinic_name]));
  const reversed = new Set(ledger.map((p) => p.reverses_id));
  const practice = new Set([
    ...online.filter((p) => !p.live).map((p) => p.payment_id),
    ...charges.filter((x) => !x.live).map((x) => x.charge.payment_id),
  ]);
  const row = (
    clinicId: string,
    r: Pick<PaymentRow, 'id' | 'status' | 'amount_paise' | 'on'> & Partial<PaymentRow>,
  ): PaymentRow => ({
    clinic_id: clinicId,
    clinic_name: names.get(clinicId) ?? '',
    method: null,
    reference: null,
    practice: false,
    started_on: null,
    closed: false,
    ...r,
  });

  // A clinic has at most one open payment. It belongs to what the clinic owes first.
  const open = new Map(online.filter((p) => p.status === 'open').map((p) => [p.clinic_id, p]));
  const owed = accounts.flatMap((a) => {
    const closed = waiting.get(a.clinic_id) === 'payment';
    const rows: PaymentRow[] = [];
    const add = (status: 'late' | 'due', on: string, amount_paise: number) => {
      const started = open.get(a.clinic_id);
      open.delete(a.clinic_id);
      rows.push(
        row(a.clinic_id, {
          id: `${status}:${a.clinic_id}`,
          status,
          amount_paise,
          on,
          closed: closed && rows.length === 0,
          started_on: started ? dayOf(started.created_at) : null,
          practice: started ? !started.live : false,
        }),
      );
    };
    if (a.overdue_since) add('late', a.overdue_since, a.overdue_paise);
    if (a.next_due_on) add('due', a.next_due_on, a.next_due_paise);
    return rows;
  });
  const started = [...open.values()].map((p) =>
    row(p.clinic_id, {
      id: p.id,
      status: 'started',
      amount_paise: p.amount_paise,
      on: dayOf(p.created_at),
      method: 'online',
      practice: !p.live,
      closed: waiting.get(p.clinic_id) === 'payment',
    }),
  );

  const over = [
    ...ledger
      .filter((p) => p.reverses_id === null)
      .map((p) =>
        row(p.clinic_id, {
          id: p.id,
          status: reversed.has(p.id) ? 'reversed' : 'paid',
          amount_paise: p.amount_paise,
          on: p.paid_on,
          method: p.method,
          reference: p.reference,
          practice: practice.has(p.id),
        }),
      ),
    ...online
      .filter((p) => p.status === 'closed')
      .map((p) =>
        row(p.clinic_id, {
          id: p.id,
          status: 'not_finished',
          amount_paise: p.amount_paise,
          on: dayOf(p.created_at),
          method: 'online',
          practice: !p.live,
        }),
      ),
    ...charges
      .filter((x) => x.charge.status === 'failed')
      .map(({ charge, live }) =>
        row(charge.clinic_id, {
          id: charge.id,
          status: 'failed',
          amount_paise: charge.amount_paise,
          on: charge.charge_on,
          method: 'autopay',
          practice: !live,
        }),
      ),
  ];

  const sum = (rows: readonly PaymentRow[]) => rows.reduce((n, r) => n + r.amount_paise, 0);
  return {
    totals: {
      received_this_month_paise: sum(
        over.filter(
          (r) => r.status === 'paid' && !r.practice && r.on.slice(0, 7) === today.slice(0, 7),
        ),
      ),
      late_paise: sum(owed.filter((r) => r.status === 'late')),
      due_soon_paise: accounts.reduce((n, a) => n + (a.due_soon ? a.next_due_paise : 0), 0),
    },
    payments: [
      ...[...owed, ...started].sort((a, b) => a.on.localeCompare(b.on)),
      ...over.sort((a, b) => b.on.localeCompare(a.on)),
    ],
  };
}
