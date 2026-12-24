// Money and dates as this section shows them. Paise are never rounded away.
import type { PaymentMethod } from '../../lib/admin-api';

export const METHOD_WORDS: Record<PaymentMethod, string> = {
  upi: 'UPI',
  bank_transfer: 'Bank transfer',
  cash: 'Cash',
  card: 'Card',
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

export const todayInIndia = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/** "1,499" or "1499.50" in rupees to whole paise; null if it is not an amount above zero. */
export function toPaise(text: string): number | null {
  const clean = text.replace(/[,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const paise = Math.round(Number(clean) * 100);
  return paise > 0 && paise <= 1_000_000_000 ? paise : null;
}
