import type { FeeReply } from './api-client';
import type { CheckInPayment, QueueItemDto } from './types';

/** The most the API takes as one fee, in rupees. */
export const MAX_FEE_INR = 50_000;

export const rupees = (amount: number) => `₹${amount.toLocaleString('en-IN')}`;

/** Whole rupees as typed, e.g. `500` or `1,000`. null when it is not an amount. */
export function parseRupees(raw: string): number | null {
  const compact = raw.replace(/[,\s]/g, '');
  if (!/^\d{1,6}$/.test(compact)) return null;
  return Number(compact);
}

/**
 * Cash handed over against the fee. Blank means the exact fee. The front desk records the whole fee
 * or nothing, so cash that falls short cannot be recorded as paid.
 */
export function cashCheck(fee: number, received: string): { back: number; short: number } | null {
  if (!received.trim()) return { back: 0, short: 0 };
  const got = parseRupees(received);
  if (got === null) return null;
  return { back: Math.max(0, got - fee), short: Math.max(0, fee - got) };
}

/**
 * Part cash, part UPI, or only a part of the fee: the rest then stays `due`. `problem` says why it
 * can't be saved, or is empty.
 */
export function splitCheck(
  fee: number,
  cashText: string,
  upiText: string,
): { cash: number; upi: number; due: number; problem: string } {
  const cash = cashText.trim() ? parseRupees(cashText) : 0;
  const upi = upiText.trim() ? parseRupees(upiText) : 0;
  if (cash === null || upi === null) {
    return { cash: 0, upi: 0, due: 0, problem: 'Enter the amounts in whole rupees' };
  }
  const missing = fee - cash - upi;
  let problem = '';
  if (missing < 0) problem = `${rupees(-missing)} more than the fee`;
  else if (cash + upi === 0) problem = 'Enter what was paid in cash, by UPI, or both';
  return { cash, upi, due: Math.max(0, missing), problem };
}

/** Plain words for why a money dock refused a payment (`payment_error`). */
const REFUSALS: Record<string, string> = {
  day_closed: 'the day is closed',
  already_paid: 'this visit already has a payment recorded another way',
  bill_open: 'this visit has an open bill. Take the payment in Billing',
  no_amount: 'the fee is ₹0',
  visit_paid_in_billing: 'this visit is billed in Billing',
  visit_paid_in_fee_tally: 'this visit is already paid in Fee Tally',
  payments_taken_in_billing: 'payments are taken in Billing',
  split_needs_billing: 'cash and UPI together can only be saved in Billing',
  payment_not_saved: 'it was not saved the first time',
};

export const refusalReason = (code: string | null | undefined) =>
  REFUSALS[code ?? ''] ?? 'something went wrong while saving it';

const METHOD_WORDS: Record<CheckInPayment, string> = {
  cash: 'cash',
  upi: 'UPI',
  split: 'cash and UPI',
  due: '',
};

export interface ChosenPayment {
  method: CheckInPayment;
  fee: number;
  /** Change to give back for cash. */
  back: number;
  /** What was paid, when that is less than the fee. */
  paid?: number;
}

export interface CheckInNotice {
  tone: 'info' | 'warn';
  lead: string;
  text: string;
}

/** What to tell reception after a check-in. A refused payment is never worded as paid. */
export function checkInNotice(
  reply: FeeReply,
  token: string,
  chosen: ChosenPayment,
  lead = `Token ${token} given.`,
): CheckInNotice {
  if (reply.payment_saved === false) {
    const what = `The ${rupees(chosen.paid ?? chosen.fee)} ${METHOD_WORDS[chosen.method]} payment was not saved: ${refusalReason(reply.payment_error)}.`;
    const now =
      reply.fee_status === 'due' || reply.fee_status === undefined
        ? 'The fee is still due.'
        : 'Check the payment in Billing.';
    return { tone: 'warn', lead, text: `${what} ${now}` };
  }
  if (reply.payment_error) {
    // Nothing was paid, and what is owed is written down nowhere else.
    return {
      tone: 'warn',
      lead,
      text: `The ${rupees(chosen.fee)} to pay later is not in Billing: ${refusalReason(reply.payment_error)}. Make the bill in Billing.`,
    };
  }
  return { tone: 'info', lead, text: chosen.back > 0 ? `Give back ${rupees(chosen.back)}.` : '' };
}

/** What to tell reception after taking the fee of a patient already in the queue. */
export function paymentNotice(
  reply: FeeReply,
  token: string,
  chosen: ChosenPayment,
): CheckInNotice {
  const saved =
    chosen.method === 'due' ? `Token ${token} pays later.` : `Payment for token ${token} saved.`;
  const notice = checkInNotice(reply, token, chosen, saved);
  return notice.tone === 'warn' ? { ...notice, lead: `Token ${token}.` } : notice;
}

/** Can a payment be taken for this row? Also when nothing about its fee is written down yet. */
export const canTakeFee = (item: Pick<QueueItemDto, 'fee_status' | 'fee_amount_paise'>): boolean =>
  item.fee_amount_paise === null || (item.fee_status === 'due' && item.fee_amount_paise > 0);

/** The payment words on a waiting row, from what the server has saved. */
export function feeLabel(item: Pick<QueueItemDto, 'fee_status' | 'fee_amount_paise'>): {
  text: string;
  due: boolean;
} {
  const amount = item.fee_amount_paise === null ? null : rupees(item.fee_amount_paise / 100);
  if (item.fee_status === 'cash') return { text: `Cash ${amount ?? ''}`.trim(), due: false };
  if (item.fee_status === 'upi') return { text: `UPI ${amount ?? ''}`.trim(), due: false };
  if (item.fee_status === 'due') return { text: amount ? `${amount} due` : 'Fee due', due: true };
  if (amount === null) return { text: 'Fee due', due: true };
  if (item.fee_amount_paise === 0) return { text: 'Nothing due', due: false };
  // No status but an amount: paid in Billing by card or another way.
  return { text: `Paid ${amount}`, due: false };
}
