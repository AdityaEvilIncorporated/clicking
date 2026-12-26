import type {
  CreateReminderInput,
  DispatchMode,
  DispatchResponse,
  QueueFilter,
  QueueResponse,
  ReminderLanguage,
  ReminderQueueItem,
  UpdateReminderInput,
} from '../api/schemas';

const BASE = '/api/d/followup-reminders';

export interface ClinicPatientOption {
  id: string;
  full_name: string;
}

export class FollowupApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
  }
}

async function readErrorCode(res: Response): Promise<string> {
  const payload = (await res.json().catch(() => null)) as { error?: unknown } | null;
  if (payload && typeof payload.error === 'string') return payload.error;
  return `http_${res.status}`;
}

export async function fetchReminderQueue(
  filter: QueueFilter,
  options: { patientId?: string; q?: string; fetcher?: typeof fetch } = {},
): Promise<QueueResponse> {
  const doFetch = options.fetcher ?? globalThis.fetch;
  const params = new URLSearchParams({ filter });
  if (options.patientId) params.set('patient_id', options.patientId);
  const q = options.q?.trim().slice(0, 120);
  // A name never goes into the address (T-080).
  const res = q
    ? await doFetch(`${BASE}/queue/search?${params.toString()}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ q }),
      })
    : await doFetch(`${BASE}/queue?${params.toString()}`, {
        method: 'GET',
        credentials: 'include',
      });
  if (!res.ok) throw new FollowupApiError(await readErrorCode(res), res.status);
  return (await res.json()) as QueueResponse;
}

export async function createReminderItem(
  input: CreateReminderInput,
  fetcher?: typeof fetch,
): Promise<ReminderQueueItem> {
  const doFetch = fetcher ?? globalThis.fetch;
  const res = await doFetch(`${BASE}/items`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new FollowupApiError(await readErrorCode(res), res.status);
  const body = (await res.json()) as { item: ReminderQueueItem };
  return body.item;
}

export async function dispatchReminderItem(
  id: string,
  input: { mode: DispatchMode; language?: ReminderLanguage },
  fetcher?: typeof fetch,
): Promise<DispatchResponse> {
  const doFetch = fetcher ?? globalThis.fetch;
  const res = await doFetch(`${BASE}/items/${encodeURIComponent(id)}/dispatch`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new FollowupApiError(await readErrorCode(res), res.status);
  return (await res.json()) as DispatchResponse;
}

export async function updateReminderItem(
  id: string,
  patch: UpdateReminderInput,
  fetcher?: typeof fetch,
): Promise<ReminderQueueItem> {
  const doFetch = fetcher ?? globalThis.fetch;
  const res = await doFetch(`${BASE}/items/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new FollowupApiError(await readErrorCode(res), res.status);
  const body = (await res.json()) as { item: ReminderQueueItem };
  return body.item;
}

export async function searchClinicPatients(
  query: string,
  fetcher?: typeof fetch,
): Promise<ClinicPatientOption[]> {
  const q = query.trim().slice(0, 120);
  if (!q) return fetchClinicPatients(fetcher);
  const doFetch = fetcher ?? globalThis.fetch;
  const res = await doFetch('/api/patients/search', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q }),
  });
  if (!res.ok) return [];
  const body = (await res.json().catch(() => null)) as {
    patients?: Array<{ id?: unknown; full_name?: unknown }>;
  } | null;
  if (!Array.isArray(body?.patients)) return [];
  return body.patients
    .filter(
      (p): p is { id: string; full_name: string } =>
        typeof p.id === 'string' && typeof p.full_name === 'string',
    )
    .map((p) => ({ id: p.id, full_name: p.full_name }));
}

export async function fetchClinicPatients(fetcher?: typeof fetch): Promise<ClinicPatientOption[]> {
  const doFetch = fetcher ?? globalThis.fetch;
  const res = await doFetch('/api/patients?limit=50', {
    method: 'GET',
    credentials: 'include',
  });
  if (!res.ok) return [];
  const body = (await res.json().catch(() => null)) as {
    patients?: Array<{ id?: unknown; full_name?: unknown }>;
  } | null;
  if (!Array.isArray(body?.patients)) return [];
  return body.patients
    .filter(
      (p): p is { id: string; full_name: string } =>
        typeof p.id === 'string' && typeof p.full_name === 'string',
    )
    .map((p) => ({ id: p.id, full_name: p.full_name }));
}
