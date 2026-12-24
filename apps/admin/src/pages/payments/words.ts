// Money and dates as this section shows them. Paise are never rounded away.
import type {
  AdminPayment,
  AutopayConnection,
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
};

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
  problem: 'The payment company’s keys don’t work. Check them under AI and connections.',
};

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
