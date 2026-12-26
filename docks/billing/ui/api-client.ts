import type {
  CashOutInput,
  CreateInvoiceInput,
  DayCloseInput,
  PaymentInput,
  PaymentMethod,
  WriteOffInput,
} from '../api/schemas';
import type {
  BillingInvoiceDto,
  BillingPatientOptionDto,
  BillingReceiptDto,
  BillingSummaryDto,
  PatientBillDto,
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

/** The typed text goes in the body, never in the address, which can end up in logs (T-080). */
export function searchBillingPatients(
  q: string,
): Promise<{ ok: true; patients: BillingPatientOptionDto[] }> {
  return requestJson('/patients/search', { method: 'POST', body: JSON.stringify({ q }) });
}

export function createInvoice(
  payload: CreateInvoiceInput,
): Promise<{ ok: true; invoice?: BillingInvoiceDto }> {
  return requestJson<{ ok: true; invoice?: BillingInvoiceDto }>('/invoices', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function addPayments(
  invoiceId: string,
  payload: { payments: PaymentInput[]; expected_due_paise: number },
): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>(`/invoices/${encodeURIComponent(invoiceId)}/payments`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function recordCashOut(payload: CashOutInput): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>('/cash-outs', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function cancelCashOut(id: string, reason: string): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>(`/cash-outs/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function closeDay(payload: DayCloseInput): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>('/day-close', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function reopenDay(date: string, reason: string): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>('/day-close/reopen', {
    method: 'POST',
    body: JSON.stringify({ date, reason }),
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

export function writeOffInvoice(invoiceId: string, payload: WriteOffInput): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>(`/invoices/${encodeURIComponent(invoiceId)}/write-off`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchPatientBills(
  patientId: string,
): Promise<{ ok: true; invoices: PatientBillDto[] }> {
  return requestJson<{ ok: true; invoices: PatientBillDto[] }>(
    `/patients/${encodeURIComponent(patientId)}/invoices`,
  );
}

export function fetchInvoiceReceipt(
  invoiceId: string,
): Promise<{ ok: true; receipt: BillingReceiptDto }> {
  return requestJson<{ ok: true; receipt: BillingReceiptDto }>(
    `/invoices/${encodeURIComponent(invoiceId)}/receipt`,
  );
}
