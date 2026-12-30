const BASE = '/api/d/offline-use/computers';

export interface ComputerDto {
  id: string;
  label: string;
  status: 'requested' | 'approved' | 'removed';
  requested_at: string;
}
export interface ComputersDto {
  clinic_id: string;
  can_approve: boolean;
  computers: ComputerDto[];
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { credentials: 'include', ...init });
  const body = (await res.json().catch(() => null)) as
    (T & { code?: string; error?: string }) | null;
  if (res.ok && body) return body;
  throw new Error(
    body?.code === 'NOT_SAVED' && body.error
      ? body.error
      : body?.error === 'too_many_computers'
        ? 'The clinic has 50 computers in the list. Remove one first.'
        : 'That did not work. Try again.',
  );
}

export const fetchComputers = () => call<ComputersDto>('');
export const addComputer = (label: string) =>
  call<{ computer: ComputerDto }>('', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ label }),
  });
export const approveComputer = (id: string) => call(`/${id}/approve`, { method: 'POST' });
export const removeComputer = (id: string) => call(`/${id}/remove`, { method: 'POST' });
