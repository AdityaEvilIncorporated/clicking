import type { Tx } from '@clinic-os/db/client';
import {
  enabledProviders,
  type DockEnv,
  type EnabledProvider,
  type VisitPayment,
} from '@clinic-os/dock-sdk/server';
import { safeLog } from '@clinic-os/station/observability';
import type { Context } from 'hono';
import type { FeeStatus } from './schemas';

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

/** Card and other are taken in Billing only. The front desk knows cash, UPI and due. */
export const shownFeeStatus = (fee: VisitPayment | undefined): FeeStatus | null => {
  if (!fee) return 'due';
  return fee.method === 'cash' || fee.method === 'upi' ? fee.method : null;
};

export interface FeeOutcome {
  fee_status: FeeStatus;
  fee_amount_paise: number;
  /** null when there was nothing to save: the fee is due, or the clinic has no money dock. */
  payment_saved: boolean | null;
  /** Why the money dock did not save it, e.g. `day_closed`. */
  payment_error: string | null;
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
    method: FeeStatus;
    amountPaise: number;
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
    return {
      outcome: {
        fee_status: input.method,
        fee_amount_paise: input.amountPaise,
        payment_saved: null,
        payment_error: null,
      },
      count,
    };
  }
  const fee = (await savedFees(tx, docks, input.clinicId, [input.encounterId])).get(
    input.encounterId,
  );
  const saved = (fee?.method ?? 'due') === input.method;
  return {
    outcome: {
      fee_status: shownFeeStatus(fee) ?? 'due',
      fee_amount_paise: fee?.amountPaise ?? input.amountPaise,
      payment_saved: input.method === 'due' ? null : saved,
      payment_error: error ?? (saved ? null : 'already_paid'),
    },
    count,
  };
}
