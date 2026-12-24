// The record of admin changes: reading, filters and the file (T-070).
import { ApiClientError, requestJson } from './client';

export interface HistoryFilter {
  group?: string;
  person?: string;
  /** Days, both included: 2026-12-24. */
  from?: string;
  to?: string;
}

export interface HistoryItem {
  id: string;
  at: string;
  who: string;
  who_email: string | null;
  action: string;
  what: string;
  where: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

export interface AdminHistoryResponse {
  ok: true;
  page: number;
  has_more: boolean;
  items: HistoryItem[];
  people: { user_id: string; name: string; email: string }[];
}

function query(filter: HistoryFilter, page?: number): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(filter)) if (value) params.set(name, value);
  if (page && page > 1) params.set('page', String(page));
  const text = params.toString();
  return text ? `?${text}` : '';
}

export function getAdminHistory(
  filter: HistoryFilter,
  page: number,
): Promise<AdminHistoryResponse> {
  return requestJson(`/api/admin/history${query(filter, page)}`, { method: 'GET' });
}

export async function downloadAdminHistory(filter: HistoryFilter): Promise<void> {
  const res = await fetch(`/api/admin/history/export${query(filter)}`, {
    credentials: 'same-origin',
  });
  if (!res.ok) throw new ApiClientError(res.status, `HTTP_${res.status}`, 'Download failed');
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'soma-history.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
