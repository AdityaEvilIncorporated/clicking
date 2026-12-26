import type { FeeReply } from './api-client';
import type { CheckInPayment, QueueItemDto } from './types';

/** The most the API takes as one fee, in rupees. */
export const MAX_FEE_INR = 50_000;

export const rupees = (amount: number) => `₹${amount.toLocaleString('en-IN')}`;

/** Formats integer paise to INR string without float drift, e.g. 50000 -> "₹500", 26250 -> "₹262.50". */
export function rupeesFromPaise(paise: number): string {
  const safe = Number.isFinite(paise) ? Math.trunc(paise) : 0;
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const rem = abs % 100;
  const formatted = whole.toLocaleString('en-IN');
  const body = rem === 0 ? `₹${formatted}` : `₹${formatted}.${String(rem).padStart(2, '0')}`;
  return negative ? `-${body}` : body;
}

export const GST_SLAB_OPTIONS = [
  { bps: 500, label: '5%' },
  { bps: 1200, label: '12%' },
  { bps: 1800, label: '18%' },
  { bps: 2800, label: '28%' },
] as const;

export interface ReceptionBillBreakdown {
  basePaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  gstPaise: number;
  totalPaise: number;
  gstBps: number;
  gstMode: 'exclusive' | 'inclusive';
}

/**
 * Exact integer-paise GST breakdown matching Billing's `calculateFeeWithGst`
 * so Reception and Billing always agree to the paisa.
 */
export function computeReceptionBill(
  feeInr: number,
  applyGst: boolean,
  gstBps: number,
  gstMode: 'exclusive' | 'inclusive' = 'exclusive',
): ReceptionBillBreakdown {
  const basePaise = Math.max(0, Math.round(feeInr * 100));
  const effectiveBps = applyGst ? Math.max(0, Math.min(2800, Math.trunc(gstBps))) : 0;
  if (effectiveBps === 0) {
    return {
      basePaise,
      taxablePaise: basePaise,
      cgstPaise: 0,
      sgstPaise: 0,
      gstPaise: 0,
      totalPaise: basePaise,
      gstBps: 0,
      gstMode,
    };
  }
  if (gstMode === 'inclusive') {
    const taxablePaise = Math.floor(
      (basePaise * 10000 + Math.floor((10000 + effectiveBps) / 2)) / (10000 + effectiveBps),
    );
    const gstPaise = basePaise - taxablePaise;
    const cgstPaise = Math.floor(gstPaise / 2);
    const sgstPaise = gstPaise - cgstPaise;
    return {
      basePaise,
      taxablePaise,
      cgstPaise,
      sgstPaise,
      gstPaise,
      totalPaise: basePaise,
      gstBps: effectiveBps,
      gstMode,
    };
  }
  const gstPaise = Math.floor((basePaise * effectiveBps + 5000) / 10000);
  const cgstPaise = Math.floor(gstPaise / 2);
  const sgstPaise = gstPaise - cgstPaise;
  return {
    basePaise,
    taxablePaise: basePaise,
    cgstPaise,
    sgstPaise,
    gstPaise,
    totalPaise: basePaise + gstPaise,
    gstBps: effectiveBps,
    gstMode,
  };
}

/** Formats GST basis points to percentage label, e.g. 1800 -> "18%", 250 -> "2.5%". */
export function formatGstPercent(gstBps: number): string {
  const bps = Math.max(0, Math.trunc(gstBps));
  const whole = Math.floor(bps / 100);
  const rem = bps % 100;
  if (rem === 0) return `${whole}%`;
  const frac = String(rem).padStart(2, '0').replace(/0+$/, '');
  return `${whole}.${frac}%`;
}

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
] as const;
const TENS = [
  '',
  '',
  'Twenty',
  'Thirty',
  'Forty',
  'Fifty',
  'Sixty',
  'Seventy',
  'Eighty',
  'Ninety',
] as const;

function under100Words(n: number): string {
  if (n < 20) return ONES[n] ?? '';
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o > 0 ? `${TENS[t] ?? ''} ${ONES[o] ?? ''}` : (TENS[t] ?? '');
}

function under1000Words(n: number): string {
  const h = Math.floor(n / 100);
  const rem = n % 100;
  const parts: string[] = [];
  if (h > 0) parts.push(`${ONES[h] ?? ''} Hundred`);
  if (rem > 0) parts.push(under100Words(rem));
  return parts.join(' ');
}

function indianIntWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 10_000_000);
  const remCrore = n % 10_000_000;
  const lakh = Math.floor(remCrore / 100_000);
  const remLakh = remCrore % 100_000;
  const thousand = Math.floor(remLakh / 1000);
  const rest = remLakh % 1000;
  if (crore > 0) parts.push(`${indianIntWords(crore)} Crore`);
  if (lakh > 0) parts.push(`${under100Words(lakh)} Lakh`);
  if (thousand > 0) parts.push(`${under100Words(thousand)} Thousand`);
  if (rest > 0) parts.push(under1000Words(rest));
  return parts.join(' ');
}

/** Converts integer paise to Indian currency words, e.g. 59000 -> "Rupees Five Hundred Ninety Only". */
export function rupeesInWords(paise: number): string {
  const safe = Math.max(0, Math.trunc(Number.isFinite(paise) ? paise : 0));
  const whole = Math.floor(safe / 100);
  const remPaise = safe % 100;
  if (remPaise === 0) {
    return `Rupees ${indianIntWords(whole)} Only`;
  }
  return `Rupees ${indianIntWords(whole)} and ${under100Words(remPaise)} Paise Only`;
}

/** Whole rupees as typed, e.g. `500` or `1,000`. null when it is not an amount. */
export function parseRupees(raw: string): number | null {
  const compact = raw.replace(/[,\s]/g, '');
  if (!/^\d{1,6}$/.test(compact)) return null;
  return Number(compact);
}

/** Rupees (with optional up to 2 decimals) parsed into integer paise, e.g. `590.50` -> 59050. */
export function parseRupeesToPaise(raw: string): number | null {
  const compact = raw.replace(/[,\s]/g, '');
  const match = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(compact);
  if (!match) return null;
  const whole = Number(match[1]);
  const frac = (match[2] ?? '').padEnd(2, '0');
  return whole * 100 + (frac ? Number(frac) : 0);
}

/**
 * Cash handed over against the fee (in rupees or exact paise via `cashCheckPaise`).
 * Blank means the exact fee.
 */
export function cashCheck(fee: number, received: string): { back: number; short: number } | null {
  if (!received.trim()) return { back: 0, short: 0 };
  const got = parseRupees(received);
  if (got === null) return null;
  return { back: Math.max(0, got - fee), short: Math.max(0, fee - got) };
}

/** Cash handed over against an exact total in paise (supports decimal GST totals like ₹262.50). */
export function cashCheckPaise(
  totalPaise: number,
  received: string,
): { backPaise: number; shortPaise: number } | null {
  if (!received.trim()) return { backPaise: 0, shortPaise: 0 };
  const gotPaise = parseRupeesToPaise(received);
  if (gotPaise === null) return null;
  return {
    backPaise: Math.max(0, gotPaise - totalPaise),
    shortPaise: Math.max(0, totalPaise - gotPaise),
  };
}

/** Split payment validation in exact integer paise (supports decimal GST totals). */
export function splitCheckPaise(
  totalPaise: number,
  cashText: string,
  upiText: string,
): { cashPaise: number; upiPaise: number; duePaise: number; problem: string } {
  const cashPaise = cashText.trim() ? parseRupeesToPaise(cashText) : 0;
  const upiPaise = upiText.trim() ? parseRupeesToPaise(upiText) : 0;
  if (cashPaise === null || upiPaise === null) {
    return { cashPaise: 0, upiPaise: 0, duePaise: 0, problem: 'Enter the amounts in rupees' };
  }
  const missing = totalPaise - cashPaise - upiPaise;
  let problem = '';
  if (missing < 0) problem = `${rupeesFromPaise(-missing)} more than the total`;
  else if (cashPaise + upiPaise === 0) problem = 'Enter what was paid in cash, by UPI, or both';
  return { cashPaise, upiPaise, duePaise: Math.max(0, missing), problem };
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
  /** Base consultation fee in rupees (before exclusive GST). */
  fee: number;
  /** Change to give back for cash (in rupees, rounded to paise). */
  back: number;
  /** Exact change in paise, when GST totals include paise. */
  backPaise?: number;
  /** What was paid, when that is less than the fee. */
  paid?: number;
  paidPaise?: number;
  /** Exact grand total in paise (including GST when applied). */
  totalPaise?: number;
  gstPaise?: number;
  applyGst?: boolean;
  gstBps?: number;
}

export interface CheckInNotice {
  tone: 'info' | 'warn';
  lead: string;
  text: string;
  invoiceId?: string | null;
}

/** What to tell reception after a check-in. A refused payment is never worded as paid. */
export function checkInNotice(
  reply: FeeReply,
  token: string,
  chosen: ChosenPayment,
  lead = `Token ${token} given.`,
): CheckInNotice {
  const shownTotal =
    chosen.totalPaise !== undefined ? rupeesFromPaise(chosen.totalPaise) : rupees(chosen.fee);
  const shownPaid =
    chosen.paidPaise !== undefined
      ? rupeesFromPaise(chosen.paidPaise)
      : chosen.paid !== undefined
        ? rupees(chosen.paid)
        : shownTotal;
  const invoiceId = reply.invoice_id ?? null;
  const invoiceField = invoiceId ? { invoiceId } : {};
  if (reply.payment_saved === false) {
    const what = `The ${shownPaid} ${METHOD_WORDS[chosen.method]} payment was not saved: ${refusalReason(reply.payment_error)}.`;
    const now =
      reply.fee_status === 'due' || reply.fee_status === undefined
        ? 'The fee is still due.'
        : 'Check the payment in Billing.';
    return { tone: 'warn', lead, text: `${what} ${now}`, ...invoiceField };
  }
  if (reply.payment_error) {
    // Nothing was paid, and what is owed is written down nowhere else.
    return {
      tone: 'warn',
      lead,
      text: `The ${shownTotal} to pay later is not in Billing: ${refusalReason(reply.payment_error)}. Make the bill in Billing.`,
      ...invoiceField,
    };
  }
  const backText =
    chosen.backPaise !== undefined
      ? chosen.backPaise > 0
        ? `Give back ${rupeesFromPaise(chosen.backPaise)}.`
        : ''
      : chosen.back > 0
        ? `Give back ${rupees(chosen.back)}.`
        : '';
  return { tone: 'info', lead, text: backText, ...invoiceField };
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
  const amount = item.fee_amount_paise === null ? null : rupeesFromPaise(item.fee_amount_paise);
  if (item.fee_status === 'cash') return { text: `Cash ${amount ?? ''}`.trim(), due: false };
  if (item.fee_status === 'upi') return { text: `UPI ${amount ?? ''}`.trim(), due: false };
  if (item.fee_status === 'due') return { text: amount ? `${amount} due` : 'Fee due', due: true };
  if (amount === null) return { text: 'Fee due', due: true };
  if (item.fee_amount_paise === 0) return { text: 'Nothing due', due: false };
  // No status but an amount: paid in Billing by card or another way.
  return { text: `Paid ${amount}`, due: false };
}
