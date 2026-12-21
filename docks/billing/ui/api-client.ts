import type { PaymentMethod, LineItemInput } from '../api/schemas';
import type {
  BillingPatientOptionDto,
  BillingReceiptDto,
  BillingSummaryDto,
} from './types';

const BASE = '/api/d/billing';

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    const code = typeof data.error === 'string' ? data.error : `http_${res.status}`;
    throw new Error(code);
  }
  return data as T;
}

export function fetchBillingSummary(date?: string): Promise<BillingSummaryDto> {
  const qs = date ? `?date=${encodeURIComponent(date)}` : '';
  return requestJson<BillingSummaryDto>(`/summary${qs}`);
}

export function fetchBillingPatients(query?: string): Promise<{
  ok: true;
  patients: BillingPatientOptionDto[];
}> {
  const qs = query?.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
  return requestJson<{ ok: true; patients: BillingPatientOptionDto[] }>(`/patients${qs}`);
}

export function createInvoice(payload: {
  patient_id: string;
  encounter_id?: string | null;
  line_items: LineItemInput[];
  clinic_gstin?: string | null;
  payment_method?: PaymentMethod | null;
  upi_reference?: string | null;
  note?: string | null;
  invoice_date?: string;
  settle_immediately?: boolean;
}): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>('/invoices', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function settleInvoice(
  invoiceId: string,
  payload: { payment_method: PaymentMethod; upi_reference?: string | null },
): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>(`/invoices/${encodeURIComponent(invoiceId)}/settle`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function refundInvoice(
  invoiceId: string,
  payload: {
    amount_paise: number;
    method: PaymentMethod;
    reason: string;
    reference?: string | null;
  },
): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>(`/invoices/${encodeURIComponent(invoiceId)}/refund`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchInvoiceReceipt(
  invoiceId: string,
): Promise<{ ok: true; receipt: BillingReceiptDto }> {
  return requestJson<{ ok: true; receipt: BillingReceiptDto }>(
    `/invoices/${encodeURIComponent(invoiceId)}/receipt`,
  );
}
