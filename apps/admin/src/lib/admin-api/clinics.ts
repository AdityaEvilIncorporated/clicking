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

/** One version of a clinic's own deal. Money is paise per billing period. */
export interface AdminDeal {
  id: string;
  version: number;
  effective_from: string;
  template_plan_id: string | null;
  name: string;
  billing_period: 'monthly' | 'quarterly' | 'yearly';
  amount_paise: number;
  /** After add-ons and a running discount, as an amount per month. */
  monthly_price_paise: number;
  gst: 'none' | 'included' | 'extra';
  setup_fee_paise: number;
  discount_paise: number;
  discount_ends_on: string | null;
  features: Record<string, AdminDealFeature>;
  trial_ends_on: string | null;
  starts_on: string;
  renews_on: string | null;
}

export interface AdminDealFeature {
  /** null = part of the amount. */
  addon_price_paise: number | null;
  /** null = no limit. */
  limits: Record<string, number | null>;
}

export interface AdminDealVersion extends AdminDeal {
  notes: string | null;
  state: 'current' | 'planned' | 'past' | 'replaced';
}

export interface AdminDealsResponse {
  ok: true;
  /** Newest first. */
  versions: AdminDealVersion[];
  features: Array<{ id: string; name: string; meters: Array<{ key: string; label: string }> }>;
  templates: Array<{
    id: string;
    name: string;
    monthly_price_paise: number;
    features: Record<string, AdminDealFeature>;
  }>;
}

export interface AdminDealInput extends Omit<
  AdminDeal,
  'id' | 'version' | 'effective_from' | 'monthly_price_paise'
> {
  based_on_version: number;
  /** The day it starts, YYYY-MM-DD in India. null = now. */
  effective_on: string | null;
  notes: string | null;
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
    status: 'trialing' | 'active' | 'past_due' | 'cancelled';
    starts_at: string;
    ends_at: string | null;
  } | null;
  deal: AdminDeal | null;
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
  body: { status: 'trialing' | 'active' | 'past_due' | 'cancelled' },
): Promise<{ ok: true; enabled_docks: string[] }> {
  return requestJson(`/api/admin/clinics/${encodeURIComponent(clinicId)}/subscription`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

export function listClinicDeals(clinicId: string): Promise<AdminDealsResponse> {
  return requestJson(`/api/admin/clinics/${encodeURIComponent(clinicId)}/deals`, { method: 'GET' });
}

export function saveClinicDeal(
  clinicId: string,
  body: AdminDealInput,
): Promise<{ ok: true; version: number; enabled_docks: string[] }> {
  return requestJson(`/api/admin/clinics/${encodeURIComponent(clinicId)}/deals`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}
