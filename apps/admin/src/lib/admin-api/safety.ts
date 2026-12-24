// The safety locks and their state. Read only: no route changes one (T-070).
import { requestJson } from './client';

export interface SafetyLock {
  key: string;
  title: string;
  state: 'on' | 'built_in' | 'problem' | 'unknown';
  detail: string;
}

export interface AdminSafetyResponse {
  ok: true;
  locks: SafetyLock[];
}

export function getAdminSafety(): Promise<AdminSafetyResponse> {
  return requestJson('/api/admin/safety', { method: 'GET' });
}
