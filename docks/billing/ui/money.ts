import { parseRupeesToPaise, type PaymentInput, type PaymentMethod } from '../api/schemas';

export const METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: 'Cash',
  upi: 'UPI',
  card: 'Card',
  other: 'Other',
};
export const METHODS = ['cash', 'upi', 'card', 'other'] as const;

/** One method for the whole amount, or 'split' for several methods or only a part. */
export type PayMode = PaymentMethod | 'split';

export interface PaymentDraft {
  mode: PayMode;
  /** Rupees typed per method, used when mode is 'split'. */
  split: Record<PaymentMethod, string>;
  /** Rupees handed over in notes. Empty when staff did not type it. */
  cashReceived: string;
  reference: string;
}

export const emptyPaymentDraft = (mode: PayMode = 'cash'): PaymentDraft => ({
  mode,
  split: { cash: '', upi: '', card: '', other: '' },
  cashReceived: '',
  reference: '',
});

export interface ReadPayments {
  payments: PaymentInput[];
  cashPaise: number;
  /** What to give back, or null when no cash received was typed. */
  changePaise: number | null;
  /** What stays due after these payments. */
  leftPaise: number;
  /** Why this can't be saved, in words for staff. */
  problem: string | null;
}

/** Turns what staff typed into payments. The amounts are the bill's, never the cash handed over. */
export function readPaymentDraft(draft: PaymentDraft, duePaise: number): ReadPayments {
  const payments: PaymentInput[] = [];
  let problem: string | null = null;

  for (const method of METHODS) {
    let paise = 0;
    if (draft.mode === method) paise = duePaise;
    else if (draft.mode === 'split' && draft.split[method].trim()) {
      const typed = parseRupeesToPaise(draft.split[method]);
      if (typed === null) problem = `Type the ${METHOD_LABEL[method]} amount in rupees, like 300`;
      else paise = typed;
    }
    if (paise > 0) {
      const reference = method === 'upi' ? draft.reference.trim() : '';
      payments.push({ method, amount_paise: paise, ...(reference ? { reference } : {}) });
    }
  }

  const sum = payments.reduce((n, p) => n + p.amount_paise, 0);
  const cash = payments.find((p) => p.method === 'cash');
  let changePaise: number | null = null;
  if (cash && draft.cashReceived.trim()) {
    const received = parseRupeesToPaise(draft.cashReceived);
    if (received === null) problem ??= 'Type the cash received in rupees, like 500';
    else if (received < cash.amount_paise)
      problem ??= 'The cash received is less than the cash amount';
    else {
      cash.cash_tendered_paise = received;
      changePaise = received - cash.amount_paise;
    }
  }
  if (sum > duePaise) problem ??= 'This is more than the bill';
  if (payments.length === 0 && duePaise > 0) problem ??= 'Type at least one amount';

  return {
    payments,
    cashPaise: cash?.amount_paise ?? 0,
    changePaise,
    leftPaise: Math.max(0, duePaise - sum),
    problem,
  };
}

const MESSAGES: Record<string, string> = {
  day_closed: 'This day is closed. An owner can reopen it.',
  day_changed: 'Cash was taken, refunded or paid out while you were counting. Check the new total.',
  day_not_closed: 'This day is already open.',
  day_not_started: 'This day has not started yet.',
  note_required: 'The count differs from the expected cash. Write a note to say why.',
  due_changed: 'Someone else took a payment on this bill. Check what is still due.',
  already_settled: 'This bill is already settled.',
  payment_exceeds_due: 'This is more than what is due on the bill.',
  bill_refunded: 'This bill is refunded. Make a new bill.',
  bill_written_off: 'What was due on this bill was written off. Make a new bill.',
  gstin_required: 'Enter the clinic GSTIN, or turn GST off. GST needs a GST number.',
  visit_already_billed:
    'This visit already has a bill for the consultation. Make another one only if it is for something else.',
  refund_exceeds_paid: 'The refund is more than what was paid.',
  visit_paid_in_fee_tally:
    'The fee for this visit was already taken in Fee Tally. Bill it here only if it is for something else.',
  already_cancelled: 'This entry is already cancelled.',
  id_already_used: 'This entry was not saved. Type it again.',
  amount_overflow: 'The invoice total is too large.',
  invalid_body: 'Check the bill details (such as GSTIN or amounts) and try again.',
  role_not_allowed: 'Your role can’t do this.',
};

/** Plain words for an API error code. */
export function errorText(err: unknown, fallback: string): string {
  const code = err instanceof Error ? err.message : '';
  return MESSAGES[code] ?? fallback;
}
