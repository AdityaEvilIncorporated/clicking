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

export function closeDayTally(date?: string): Promise<{
  ok: true;
  date: string;
  closed_at: string;
}> {
  return requestJson<{ ok: true; date: string; closed_at: string }>('/day-close', {
    method: 'POST',
    body: JSON.stringify(date ? { date } : {}),
  });
}
