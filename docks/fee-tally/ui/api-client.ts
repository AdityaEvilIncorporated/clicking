import type { CashOutInput, DayCloseInput } from '../api/schemas';
import type { DaySummaryDto, RecordFeePayload } from './types';

const BASE = '/api/d/fee-tally';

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

export function fetchDaySummary(date?: string): Promise<DaySummaryDto> {
  const qs = date ? `?date=${encodeURIComponent(date)}` : '';
  return requestJson<DaySummaryDto>(`/summary${qs}`);
}

export function recordFeeEntry(payload: RecordFeePayload): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>('/entries', {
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

export function closeDayTally(payload: DayCloseInput): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>('/day-close', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function reopenDayTally(date: string, reason: string): Promise<{ ok: true }> {
  return requestJson<{ ok: true }>('/day-close/reopen', {
    method: 'POST',
    body: JSON.stringify({ date, reason }),
  });
}

const MESSAGES: Record<string, string> = {
  day_closed: 'This day is closed. An owner can reopen it.',
  day_changed: 'A cash fee or cash paid out changed while you were counting. Check the new total.',
  day_not_closed: 'This day is already open.',
  day_not_started: 'This day has not started yet.',
  note_required: 'The count differs from the expected cash. Write a note to say why.',
  fee_changed: 'Someone else changed this visit’s fee. Check it below.',
  payments_taken_in_billing: 'Payments are taken in Billing.',
  visit_paid_in_billing: 'This visit is already paid in Billing.',
  already_cancelled: 'This entry is already cancelled.',
  id_already_used: 'This entry was not saved. Type it again.',
  role_not_allowed: 'Your role can’t do this.',
};

/** Plain words for an API error code. */
export function errorText(err: unknown, fallback: string): string {
  const code = err instanceof Error ? err.message : '';
  return MESSAGES[code] ?? fallback;
}
