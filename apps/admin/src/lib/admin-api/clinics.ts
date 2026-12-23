// Clinics list, onboarding, and one clinic (docks, scribe, subscription).
import { requestJson } from './client';
import type { AdminEvalRun, AdminPlan } from './common';

export interface AdminClinicListItem {
  id: string;
  name: string;
  slug: string;
  city: string | null;
  state: string | null;
  data_region: 'ap-mumbai-1' | 'ap-hyderabad-1';
  created_at: string;
  subscription_status: 'trialing' | 'active' | 'past_due' | 'cancelled' | 'none';
  plan_id: string | null;
  plan_name: string;
  monthly_price_paise: number;
  active_docks_count: number;
  doctor_count: number;
  staff_count: number;
  month_consults: number;
  scribe_live: boolean;
  latest_eval: AdminEvalRun | null;
}

export interface AdminSwitchboardDock {
  id: string;
  name: string;
  tier: 'mvp' | 'v1' | 'v2' | 'shell';
  description: string;
  enabled: boolean;
  source: 'plan' | 'override' | 'trial' | 'off';
  expires_at: string | null;
  reason: string | null;
  meter_used: number;
  meter_limit: number | null;
}

export interface AdminClinicDetail {
  ok: true;
  clinic: {
    id: string;
    name: string;
    slug: string;
    city: string | null;
    state: string | null;
    timezone: string;
    data_region: 'ap-mumbai-1' | 'ap-hyderabad-1';
    created_at: string;
  };
  subscription: {
    id: string;
    plan_id: string;
    status: 'trialing' | 'active' | 'past_due' | 'cancelled';
    starts_at: string;
    ends_at: string | null;
  } | null;
  plans: AdminPlan[];
  docks: AdminSwitchboardDock[];
  members: Array<{
    id: string;
    user_id: string;
    role: string;
    active: boolean;
    created_at: string;
    full_name: string;
    email: string;
  }>;
  requests: Array<{
    id: string;
    dock_id: string;
    note: string | null;
    status: 'open' | 'approved' | 'declined';
    created_at: string;
    resolved_at: string | null;
  }>;
  scribe: {
    live: boolean;
    eval_run_id: string | null;
    changed_at: string | null;
    latest_eval: AdminEvalRun | null;
    recent_evals: AdminEvalRun[];
  };
}

export function listAdminClinics(): Promise<{ ok: true; clinics: AdminClinicListItem[] }> {
  return requestJson('/api/admin/clinics', { method: 'GET' });
}

export function onboardAdminClinic(input: {
  name: string;
  city?: string | null;
  state?: string | null;
  data_region?: 'ap-mumbai-1' | 'ap-hyderabad-1';
  owner_email: string;
  plan_id?: string;
  starting_docks?: string[];
}): Promise<{ ok: true; clinic: { id: string; name: string }; enabled_docks: string[] }> {
  return requestJson('/api/admin/clinics', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function getAdminClinic(id: string): Promise<AdminClinicDetail> {
  return requestJson(`/api/admin/clinics/${encodeURIComponent(id)}`, { method: 'GET' });
}

export function setClinicDockOverride(
  clinicId: string,
  dockId: string,
  body: {
    enabled: boolean | null;
    source?: 'override' | 'trial';
    expires_at?: string | null;
    reason?: string | null;
  },
): Promise<{ ok: true; dock_id: string; enabled_docks: string[] }> {
  return requestJson(
    `/api/admin/clinics/${encodeURIComponent(clinicId)}/docks/${encodeURIComponent(dockId)}`,
    { method: 'PUT', body: JSON.stringify(body) },
  );
}

export function setClinicScribeLive(
  clinicId: string,
  live: boolean,
): Promise<{ ok: true; scribe: { live: boolean; eval_run_id: string | null } }> {
  return requestJson(`/api/admin/clinics/${encodeURIComponent(clinicId)}/scribe`, {
    method: 'PUT',
    body: JSON.stringify({ live }),
  });
}

export function updateClinicSubscription(
  clinicId: string,
  body: { plan_id: string; status: 'trialing' | 'active' | 'past_due' | 'cancelled' },
): Promise<{ ok: true; enabled_docks: string[] }> {
  return requestJson(`/api/admin/clinics/${encodeURIComponent(clinicId)}/subscription`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}
