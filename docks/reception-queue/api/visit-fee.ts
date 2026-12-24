import type { Tx } from '@clinic-os/db/client';
import {
  enabledProviders,
  samePayments,
  type DockEnv,
  type EnabledProvider,
  type VisitPayment,
  type VisitPayments,
} from '@clinic-os/dock-sdk/server';
import { safeLog } from '@clinic-os/station/observability';
import type { Context } from 'hono';
import type { CheckInPayment, FeeSplit, FeeStatus } from './schemas';

/*
 * The fee chosen at the front desk (T-115). While a money dock is on, a fee is only ever shown as
 * paid when that dock has the payment. With none on, the front desk keeps its own note, as before.
 */

export type MoneyDock = EnabledProvider<'payments.bill' | 'payments.record'>;

/** The clinic's money docks. The first takes new payments: Billing when it is on, else Fee Tally. */
export const moneyDocks = (c: Context<DockEnv>, tx: Tx): Promise<MoneyDock[]> =>
  enabledProviders(c, tx, ['payments.bill', 'payments.record'] as const);

/** Saved fees by visit, from every money dock: a clinic that turned Billing on today has both. */
export async function savedFees(
  tx: Tx,
  docks: readonly MoneyDock[],
  clinicId: string,
  encounterIds: readonly string[],
): Promise<Map<string, VisitPayment>> {
  const fees = new Map<string, VisitPayment>();
  for (const dock of docks) {
    for (const fee of await dock.impl.saved(tx, clinicId, encounterIds)) {
      if (!fees.has(fee.encounterId)) fees.set(fee.encounterId, fee);
    }
  }
  return fees;
}

/** Cash, UPI or due. null: paid, but split or in another way (card and other are Billing only). */
export const shownFeeStatus = (fee: VisitPayment | undefined): FeeStatus | null => {
  if (!fee) return 'due';
  const [only, second] = fee.payments;
  return !second && (only?.method === 'cash' || only?.method === 'upi') ? only.method : null;
};

type AskedPayments = Parameters<VisitPayments['record']>[1]['payments'];

/** The payments that a choice at the front desk stands for. */
export function askedPayments(
  method: CheckInPayment,
  amountPaise: number,
  split?: FeeSplit,
): AskedPayments {
  if (method === 'due') return [];
  if (method !== 'split') return [{ method, amountPaise }];
  if (!split) throw new Error('split_without_amounts');
  return [
    { method: 'cash', amountPaise: split.cash_paise },
    { method: 'upi', amountPaise: split.upi_paise },
  ];
}

export interface FeeOutcome {
  /** null: paid by card, or by several methods. */
  fee_status: FeeStatus | null;
  fee_amount_paise: number;
  /** null when there was nothing to save: the fee is due, or the clinic has no money dock. */
  payment_saved: boolean | null;
  /** Why the money dock did not save it, e.g. `day_closed`. */
  payment_error: string | null;
}

/** What to say about a fee, from what the clinic's money docks really have. */
export function feeOutcome(
  fee: VisitPayment | undefined,
  asked: AskedPayments,
  amountPaise: number,
  error: string | null,
): FeeOutcome {
  const saved = samePayments(fee?.payments ?? [], asked);
  return {
    fee_status: shownFeeStatus(fee),
    fee_amount_paise: fee?.amountPaise ?? amountPaise,
    payment_saved: asked.length === 0 ? null : saved,
    payment_error: error ?? (saved ? null : fee ? 'already_paid' : 'payment_not_saved'),
  };
}

/** With no money dock on, the front desk's own note holds one method. */
export function notedFee(asked: AskedPayments, amountPaise: number): FeeOutcome {
  const split = asked.length > 1;
  return {
    fee_status: split ? 'due' : (asked[0]?.method ?? 'due'),
    fee_amount_paise: amountPaise,
    payment_saved: split ? false : null,
    payment_error: split ? 'split_needs_billing' : null,
  };
}

/**
 * Asks the active money dock to save the fee and says what is really saved. A refusal or a fault
 * there never undoes the check-in. `count` adds the payment to the dock's monthly meter: call it
 * after the transaction.
 */
export async function takeFee(
  c: Context<DockEnv>,
  tx: Tx,
  docks: readonly MoneyDock[],
  input: {
    clinicId: string;
    encounterId: string;
    patientId: string;
    userId: string;
    amountPaise: number;
    payments: AskedPayments;
  },
): Promise<{ outcome: FeeOutcome; count: () => Promise<void> }> {
  const [active] = docks;
  let error: string | null = null;
  let meter: string | undefined;
  if (active) {
    try {
      // A savepoint, so that a fault in the money dock leaves this transaction usable.
      const result = await tx.transaction((sp) => active.impl.record(sp, input));
      error = result.error;
      meter = result.meter;
    } catch {
      // The code only: a database error can quote the row.
      safeLog('error', { code: 'INTERNAL_ERROR', clinic_id: input.clinicId });
      error = 'payment_failed';
    }
  }
  const count = async () => {
    const clinic = c.get('clinic');
    if (active && meter && clinic) {
      await c.get('entitlements')?.recordUsage(clinic, active.dockId, meter, 1);
    }
  };
  if (!active) {
    return { outcome: notedFee(input.payments, input.amountPaise), count };
  }
  const fee = (await savedFees(tx, docks, input.clinicId, [input.encounterId])).get(
    input.encounterId,
  );
  return { outcome: feeOutcome(fee, input.payments, input.amountPaise, error), count };
}
