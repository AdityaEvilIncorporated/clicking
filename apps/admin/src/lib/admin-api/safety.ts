// The safety locks and their state (T-070), and one clinic's prescription checks (T-190).
import type { SwitchableCheck } from '@clinic-os/schemas';
import { requestJson } from './client';

export interface SafetyLock {
  key: string;
  title: string;
  state: 'on' | 'some_off' | 'problem' | 'unknown';
  detail: string;
}

export interface AdminSafetyResponse {
  ok: true;
  locks: SafetyLock[];
}

export function getAdminSafety(): Promise<AdminSafetyResponse> {
  return requestJson('/api/admin/safety', { method: 'GET' });
}

export interface AdminClinicCheck {
  id: SwitchableCheck;
  off: boolean;
  reason: string | null;
  changed_at: string | null;
  changed_by: string | null;
}

/** Super Admin only. Off needs a reason. Returns every check as it is now. */
export async function setClinicCheck(
  clinicId: string,
  check: SwitchableCheck,
  change: { off: true; reason: string } | { off: false },
): Promise<AdminClinicCheck[]> {
  const res = await requestJson<{ ok: true; checks: AdminClinicCheck[] }>(
    `/api/admin/clinics/${clinicId}/checks/${check}`,
    { method: 'PUT', body: JSON.stringify(change) },
  );
  return res.checks;
}
