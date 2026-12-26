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

/**
 * Cash, UPI or due. null: nothing is due, and it was paid split or in another way (card and other are
 * Billing only), or not at all because it was written off.
 */
export const shownFeeStatus = (fee: VisitPayment | undefined): FeeStatus | null => {
  if (!fee || fee.duePaise) return 'due';
  const [only, second] = fee.payments;
  return !second && (only?.method === 'cash' || only?.method === 'upi') ? only.method : null;
};

type AskedPayments = Parameters<VisitPayments['record']>[1]['payments'];

/** Computes the grand total in integer paise for a consultation fee with optional GST. */
export function computeGstTotalPaise(
  feePaise: number,
  gstBps: number,
  mode: 'exclusive' | 'inclusive',
): number {
  const safeFee = Math.max(0, Math.trunc(feePaise));
  const safeBps = Math.max(0, Math.min(2800, Math.trunc(gstBps)));
  if (safeBps === 0 || mode === 'inclusive') return safeFee;
  return safeFee + Math.floor((safeFee * safeBps + 5000) / 10000);
}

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
    { method: 'cash' as const, amountPaise: split.cash_paise },
    { method: 'upi' as const, amountPaise: split.upi_paise },
  ].filter((p) => p.amountPaise > 0);
}

/** By two methods, or only a part of it. Billing alone can keep that. */
const isSplit = (asked: AskedPayments, amountPaise: number): boolean =>
  asked.length > 1 || (asked.length === 1 && (asked[0]?.amountPaise ?? 0) < amountPaise);

export interface FeeOutcome {
  /** null: paid by card, or by several methods. */
  fee_status: FeeStatus | null;
  /** What was paid, or the whole fee while any of it is due. */
  fee_amount_paise: number;
  /** What the patient still owes of it. */
  fee_due_paise: number;
  /** null when there was nothing to save: the fee is due, or the clinic has no money dock. */
  payment_saved: boolean | null;
  /** Why the money dock did not save the payment, or the amount due, e.g. `day_closed`. */
  payment_error: string | null;
  invoice_id?: string | null;
  invoice_number?: string | null;
  subtotal_paise?: number | null;
  gst_paise?: number | null;
  total_paise?: number | null;
}

/** What to say about a fee, from what the clinic's money docks really have. */
export function feeOutcome(
  fee: VisitPayment | undefined,
  asked: AskedPayments,
  amountPaise: number,
  error: string | null,
  saved = samePayments(fee?.payments ?? [], asked),
): FeeOutcome {
  const duePaise = fee ? (fee.duePaise ?? 0) : amountPaise;
  return {
    fee_status: shownFeeStatus(fee),
    fee_amount_paise: fee && duePaise === 0 ? fee.amountPaise : amountPaise,
    fee_due_paise: duePaise,
    payment_saved: asked.length === 0 ? null : saved,
    payment_error: error ?? (saved ? null : fee ? 'already_paid' : 'payment_not_saved'),
    invoice_id: fee?.invoiceId ?? null,
    invoice_number: fee?.invoiceNumber ?? null,
    subtotal_paise: fee?.subtotalPaise ?? null,
    gst_paise: fee?.gstPaise ?? null,
    total_paise: fee?.totalPaise ?? null,
  };
}

/** With no money dock on, the front desk's own note holds one method. */
export function notedFee(asked: AskedPayments, amountPaise: number): FeeOutcome {
  const split = isSplit(asked, amountPaise);
  const status = split ? 'due' : (asked[0]?.method ?? 'due');
  return {
    fee_status: status,
    fee_amount_paise: amountPaise,
    fee_due_paise: status === 'due' ? amountPaise : 0,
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
    applyGst?: boolean | undefined;
    gstBps?: number | undefined;
  },
): Promise<{ outcome: FeeOutcome; count: () => Promise<void> }> {
  const [active] = docks;
  let error: string | null = null;
  let meter: string | undefined;
  let recordedMeta:
    | {
        invoiceId?: string;
        invoiceNumber?: string;
        subtotalPaise?: number;
        gstPaise?: number;
        totalPaise?: number;
      }
    | undefined;
  if (active && !active.impl.takesSplit && isSplit(input.payments, input.amountPaise)) {
    error = 'split_needs_billing';
  } else if (active) {
    try {
      // A savepoint, so that a fault in the money dock leaves this transaction usable.
      const result = await tx.transaction((sp) =>
        active.impl.record(sp, {
          clinicId: input.clinicId,
          encounterId: input.encounterId,
          patientId: input.patientId,
          userId: input.userId,
          amountPaise: input.amountPaise,
          payments: input.payments,
          ...(input.applyGst !== undefined ? { applyGst: input.applyGst } : {}),
          ...(input.gstBps !== undefined ? { gstBps: input.gstBps } : {}),
        }),
      );
      error = result.error;
      meter = result.meter;
      recordedMeta = {
        ...(result.invoiceId !== undefined ? { invoiceId: result.invoiceId } : {}),
        ...(result.invoiceNumber !== undefined ? { invoiceNumber: result.invoiceNumber } : {}),
        ...(result.subtotalPaise !== undefined ? { subtotalPaise: result.subtotalPaise } : {}),
        ...(result.gstPaise !== undefined ? { gstPaise: result.gstPaise } : {}),
        ...(result.totalPaise !== undefined ? { totalPaise: result.totalPaise } : {}),
      };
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
  const outcome = feeOutcome(fee, input.payments, input.amountPaise, error, error === null);
  return {
    outcome: {
      ...outcome,
      invoice_id: outcome.invoice_id ?? recordedMeta?.invoiceId ?? null,
      invoice_number: outcome.invoice_number ?? recordedMeta?.invoiceNumber ?? null,
      subtotal_paise: outcome.subtotal_paise ?? recordedMeta?.subtotalPaise ?? null,
      gst_paise: outcome.gst_paise ?? recordedMeta?.gstPaise ?? null,
      total_paise: outcome.total_paise ?? recordedMeta?.totalPaise ?? null,
    },
    count,
  };
}

/** The visit will not take place: every money dock stops asking for what is due on it. */
export async function releaseFee(
  tx: Tx,
  docks: readonly MoneyDock[],
  input: { clinicId: string; encounterId: string; userId: string; reason: string },
): Promise<void> {
  for (const dock of docks) await dock.impl.release?.(tx, input);
}
