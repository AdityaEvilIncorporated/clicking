import type { PaymentMethod } from '../api/schemas';
import { METHOD_LABEL, METHODS } from './money';
import type { BillingInvoiceDto } from './types';

/** What a bill holds by one method: paid minus refunded, whichever day the money moved. */
export function netByMethod(invoice: BillingInvoiceDto, method: PaymentMethod): number {
  const paid = invoice.payments.reduce((n, p) => (p.method === method ? n + p.amount_paise : n), 0);
  const back = invoice.refunds.reduce((n, r) => (r.method === method ? n + r.amount_paise : n), 0);
  return paid - back;
}

/** Everything that is not cash: UPI, card and other. */
export function netNotCash(invoice: BillingInvoiceDto): number {
  return METHODS.reduce((n, m) => (m === 'cash' ? n : n + netByMethod(invoice, m)), 0);
}

/** "Cash + UPI" for a split bill, "Cash" for a plain one. */
export function methodsUsed(invoice: BillingInvoiceDto): string {
  return METHODS.filter((m) => invoice.payments.some((p) => p.method === m))
    .map((m) => METHOD_LABEL[m])
    .join(' + ');
}

export function itemsSummary(invoice: BillingInvoiceDto): string {
  if (invoice.line_items.length === 0) return '—';
  return invoice.line_items
    .map((li) => (li.quantity > 1 ? `${li.description} x${li.quantity}` : li.description))
    .join(' + ');
}

export function tokenLabel(invoice: BillingInvoiceDto): string {
  return invoice.token_number ? `${invoice.token_prefix ?? 'A'}-${invoice.token_number}` : '';
}
