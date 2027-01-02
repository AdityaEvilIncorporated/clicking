// Money and dates as this section shows them. Paise are never rounded away.
import type {
  AdminPayment,
  AdminPaymentRow,
  AutopayConnection,
  AutopayKeysState,
  AutopayPeriod,
  PaymentMethod,
} from '../../lib/admin-api';

/** What a person can choose. */
export const MANUAL_METHOD_WORDS: Record<PaymentMethod, string> = {
  upi: 'UPI',
  bank_transfer: 'Bank transfer',
  cash: 'Cash',
  card: 'Card',
};

export const METHOD_WORDS: Record<AdminPayment['method'], string> = {
  ...MANUAL_METHOD_WORDS,
  autopay: 'Autopay',
  online: 'Online, Razorpay',
};

export const PAYMENT_STATUS_WORDS: Record<AdminPaymentRow['status'], string> = {
  paid: 'Paid',
  reversed: 'Reversed',
  late: 'Not paid, late',
  due: 'Not paid yet',
  started: 'Started, not paid',
  not_finished: 'Not paid, given up',
  failed: 'Autopay failed',
};

/** Where the email of a bill stands. A bill from before bills existed was never emailed. */
export function billWords(bill: NonNullable<AdminPayment['bill']>): string {
  if (bill.no_details) return 'Waiting for AnAtom’s details';
  if (bill.mail) return bill.mail_tries > 0 ? 'The email did not go out yet' : 'Going out by email';
  if (!bill.mailed_at) return 'Not emailed';
  const day = new Date(Date.parse(bill.mailed_at) + 330 * 60_000).toISOString().slice(0, 10);
  return `Emailed on ${dayWords(day)}`;
}

export const AUTOPAY_PERIOD_WORDS: Record<AutopayPeriod, string> = {
  monthly: 'Every month',
  quarterly: 'Every 3 months',
  half_yearly: 'Every 6 months',
  yearly: 'Every year',
};

export const CONNECTION_WORDS: Record<AutopayConnection, string> = {
  none: 'No payment company is connected. Connect one under AI and connections.',
  practice: 'Practice only. No money moves.',
  test: 'Test keys. No money moves.',
  live_off: 'Real money is off.',
  live: 'Real money is on.',
  test_with_real:
    'These keys are only for testing, and Soma holds real data. Save the live keys under AI and connections.',
  problem: 'The saved keys can’t be read. Save them again under AI and connections.',
};

/** Nothing to say while the keys work, or before the company was asked. */
export const KEYS_PROBLEM: Partial<
  Record<NonNullable<AutopayKeysState>, { lead: string; next: string }>
> = {
  refused: {
    lead: 'Razorpay refuses the saved keys.',
    next: 'Nothing is charged. Save new ones under AI and connections.',
  },
  unreachable: {
    lead: 'Razorpay can’t be reached.',
    next: 'Soma tries again every hour. The keys may be fine.',
  },
};

/** Above this a clinic approves every single charge (RBI, ₹15,000). */
export const PIN_FREE_PAISE = 1_500_000;

export function rupees(paise: number): string {
  const digits = paise % 100 === 0 ? 0 : 2;
  return `₹${(paise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

const dayFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** A calendar day (YYYY-MM-DD) in words. */
export const dayWords = (day: string) => dayFormat.format(new Date(`${day}T00:00:00Z`));

/** A calendar day in India, some days from now. */
export const daysFromToday = (days: number) =>
  new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10);

export const todayInIndia = () => daysFromToday(0);

/** "1,499" or "1499.50" in rupees to whole paise; null if it is not an amount above zero. */
export function toPaise(text: string): number | null {
  const clean = text.replace(/[,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const paise = Math.round(Number(clean) * 100);
  return paise > 0 && paise <= 1_000_000_000 ? paise : null;
}

/** After terms were sent. */
export const sentWords = (held: boolean) =>
  held
    ? 'The clinic sees these terms once real money is on.'
    : 'The clinic can now approve these terms in its settings.';
