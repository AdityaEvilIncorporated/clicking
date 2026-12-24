// Dock requests inbox.
import { requestJson } from './client';

export interface AdminDockRequestItem {
  id: string;
  clinic_id: string;
  clinic_name: string;
  clinic_city: string | null;
  dock_id: string;
  dock_name: string;
  dock_tier: string;
  plan_name: string;
  monthly_price_paise: number;
  billing_period?: 'monthly' | 'quarterly' | 'yearly' | null;
  requested_by: string;
  note: string | null;
  status: 'open' | 'approved' | 'declined';
  created_at: string;
  resolved_at: string | null;
}

export function listAdminRequests(
  status: 'all' | 'open' | 'approved' | 'declined' = 'all',
): Promise<{ ok: true; requests: AdminDockRequestItem[] }> {
  return requestJson(`/api/admin/requests?status=${encodeURIComponent(status)}`, {
    method: 'GET',
  });
}

export function resolveAdminRequest(
  requestId: string,
  body: {
    decision: 'approve_included' | 'grant_trial' | 'approve_paid' | 'decline';
    trial_days?: number;
    reason?: string | null;
    addon_price_paise?: number;
    billing_period?: 'monthly' | 'quarterly' | 'yearly';
  },
): Promise<{ ok: true; enabled_docks: string[] }> {
  return requestJson(`/api/admin/requests/${encodeURIComponent(requestId)}/resolve`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}
