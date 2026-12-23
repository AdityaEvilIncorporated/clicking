export interface AdminUser {
  id: string;
  email: string;
  full_name: string;
  is_super_admin: boolean;
  two_factor_enabled: boolean;
}

export interface AdminPlan {
  id: string;
  key: string;
  name: string;
  monthly_price_paise: number;
  active: boolean;
}

export interface AdminEvalRun {
  id: string;
  dataset: 'owner_clips' | 'synthetic_gold';
  provider: string;
  ai_mode: 'mock' | 'dev_synthetic' | 'vertex_mumbai';
  cases: number;
  tp: number;
  fp: number;
  fn: number;
  predicted_rows: number;
  hallucinated_rows: number;
  pipeline_version: string;
  recorded_at: string;
  f1: number;
  passes_gate: boolean;
}

export interface AdminOverviewResponse {
  ok: true;
  kpis: {
    total_clinics: number;
    active_clinics: number;
    mrr_paise: number;
    pending_requests: number;
    monthly_cogs_paise: number;
    cogs_guardrail_paise: number;
    scribe_live_clinics: number;
    eval_runs_count: number;
  };
  pending_requests: Array<{
    id: string;
    clinic_id: string;
    clinic_name: string;
    clinic_city: string | null;
    dock_id: string;
    note: string | null;
    status: 'open' | 'approved' | 'declined';
    created_at: string;
  }>;
  quota_alerts: Array<{
    clinic_id: string;
    clinic_name: string;
    dock_id: string;
    meter_key: string;
    used: number;
    limit: number;
    percent: number;
  }>;
  plans: AdminPlan[];
}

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
  requested_by: string;
  note: string | null;
  status: 'open' | 'approved' | 'declined';
  created_at: string;
  resolved_at: string | null;
}

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = typeof body.code === 'string' ? body.code : `HTTP_${res.status}`;
    const msg =
      typeof body.error === 'string'
        ? body.error
        : typeof body.message === 'string'
          ? body.message
          : 'Request failed';
    throw new ApiClientError(res.status, code, msg);
  }
  return body as T;
}

export function formatInrPaise(paise: number): string {
  const rupees = Math.round(paise / 100);
  return `₹${rupees.toLocaleString('en-IN')}`;
}

export async function getAdminWhoAmI(): Promise<{
  ok: true;
  userId: string;
  twoFactor: boolean;
}> {
  return requestJson('/api/admin/whoami', { method: 'GET' });
}

export async function sendAdminEmailOtp(email: string): Promise<void> {
  await requestJson('/api/auth/email-otp/send-verification-otp', {
    method: 'POST',
    body: JSON.stringify({ email, type: 'sign-in' }),
  });
}

export async function signInAdminEmailOtp(
  email: string,
  otp: string,
): Promise<{ twoFactorRedirect?: boolean }> {
  return requestJson('/api/auth/sign-in/email-otp', {
    method: 'POST',
    body: JSON.stringify({ email, otp }),
  });
}

export async function enableAdminTwoFactor(): Promise<{ totpURI: string; backupCodes?: string[] }> {
  return requestJson('/api/auth/two-factor/enable', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function verifyAdminTotp(code: string): Promise<void> {
  await requestJson('/api/auth/two-factor/verify-totp', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function signOutAdmin(): Promise<void> {
  await fetch('/api/auth/sign-out', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  }).catch(() => undefined);
}

export async function fetchTestOtp(email: string): Promise<string | null> {
  try {
    const res = await requestJson<{ ok: boolean; otp?: string }>(
      `/api/auth/test-otp?channel=email&recipient=${encodeURIComponent(email)}`,
      { method: 'GET' },
    );
    return res.otp ?? null;
  } catch {
    return null;
  }
}

export function getAdminOverview(): Promise<AdminOverviewResponse> {
  return requestJson('/api/admin/overview', { method: 'GET' });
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
  },
): Promise<{ ok: true; enabled_docks: string[] }> {
  return requestJson(`/api/admin/requests/${encodeURIComponent(requestId)}/resolve`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

// ───────────── Integrations & Data Mode (T-028, Stitch b6) ─────────────

export type AdminIntegrationKind = 'ai' | 'storage' | 'realtime' | 'whatsapp' | 'email';
export type AdminDataMode = 'synthetic' | 'real';

export interface AdminIntegrationField {
  name: string;
  label: string;
  type: 'text' | 'password' | 'select' | 'textarea';
  required: boolean;
  secret: boolean;
  placeholder?: string;
  helpText?: string;
  defaultValue?: string;
  options?: Array<{ value: string; label: string }>;
}

export interface AdminProviderDescriptor {
  kind: AdminIntegrationKind;
  providerId: string;
  label: string;
  description: string;
  residency: 'india' | 'synthetic_only' | 'local';
  allowedInRealMode: boolean;
  fields: AdminIntegrationField[];
}

export interface AdminProviderConfig {
  kind: AdminIntegrationKind;
  provider_id: string;
  enabled: boolean;
  settings: Record<string, unknown>;
  secret_hints: Record<string, string>;
  has_secret: boolean;
  version: number;
  updated_at: string;
}

export interface AdminPlatformAuditEvent {
  id: string;
  actor_user_id: string | null;
  action: string;
  target: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AdminIntegrationsResponse {
  ok: true;
  data_mode: AdminDataMode;
  real_mode_confirmed_at: string | null;
  real_mode_eligible: {
    ok: boolean;
    checks: {
      india_ai_configured: boolean;
      india_ai_tested: boolean;
      scribe_eval_passed: boolean;
      no_synthetic_providers: boolean;
    };
    reasons: string[];
  };
  catalog: AdminProviderDescriptor[];
  configs: AdminProviderConfig[];
  resolved: Record<string, { provider_id: string; source: 'env' | 'config' | 'default' }>;
  audit: AdminPlatformAuditEvent[];
}

export function getAdminIntegrations(): Promise<AdminIntegrationsResponse> {
  return requestJson('/api/admin/integrations', { method: 'GET' });
}

export function saveAdminIntegration(
  kind: AdminIntegrationKind,
  body: {
    provider_id: string;
    settings: Record<string, unknown>;
    secrets: Record<string, string>;
  },
): Promise<{ ok: true; config: AdminProviderConfig }> {
  return requestJson(`/api/admin/integrations/${encodeURIComponent(kind)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

export function testAdminIntegration(
  kind: AdminIntegrationKind,
  body: {
    provider_id: string;
    settings: Record<string, unknown>;
    secrets: Record<string, string>;
  },
): Promise<{
  ok: boolean;
  kind: AdminIntegrationKind;
  provider_id: string;
  latency_ms: number;
  detail: string;
}> {
  return requestJson(`/api/admin/integrations/${encodeURIComponent(kind)}/test`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function disableAdminIntegration(
  kind: AdminIntegrationKind,
): Promise<{ ok: true; enabled?: boolean; config?: AdminProviderConfig }> {
  return requestJson(`/api/admin/integrations/${encodeURIComponent(kind)}/disable`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function updateAdminDataMode(body: {
  data_mode: AdminDataMode;
  confirm_pilot_and_consent?: boolean;
}): Promise<{
  ok: true;
  data_mode: AdminDataMode;
  real_mode_confirmed_at: string | null;
  version: number;
}> {
  return requestJson('/api/admin/system/data-mode', {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

// ───────────── Plans & Dock Catalog Matrix (T-039, Stitch b5) ─────────────

export interface AdminCatalogPlan {
  id: string;
  key: string;
  name: string;
  monthly_price_paise: number;
  active: boolean;
  created_at?: string;
  dock_ids: string[];
  active_clinics_count: number;
}

export interface AdminCatalogDock {
  id: string;
  name: string;
  tier: 'mvp' | 'v1' | 'v2' | 'shell';
  description: string;
  plan_count: number;
}

export interface AdminCatalogResponse {
  ok: true;
  plans: AdminCatalogPlan[];
  docks: AdminCatalogDock[];
  plan_docks: Array<{
    plan_id: string;
    dock_id: string;
    meter_limits: Record<string, number | null>;
  }>;
}

export function getAdminCatalog(): Promise<AdminCatalogResponse> {
  return requestJson('/api/admin/catalog', { method: 'GET' });
}

export function createAdminPlan(input: {
  key: string;
  name: string;
  monthly_price_paise: number;
  active?: boolean;
  dock_ids?: string[];
}): Promise<{ ok: true; plan: AdminCatalogPlan }> {
  return requestJson('/api/admin/plans', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function togglePlanDock(
  planId: string,
  dockId: string,
  body: { enabled: boolean; meter_limits?: Record<string, number | null> },
): Promise<{ ok: true; plan_id: string; dock_id: string; enabled: boolean; dock_ids: string[] }> {
  return requestJson(
    `/api/admin/plans/${encodeURIComponent(planId)}/docks/${encodeURIComponent(dockId)}`,
    { method: 'PUT', body: JSON.stringify(body) },
  );
}

// ───────────── Drug Master & AI Ops (T-039, Stitch b6) ─────────────

export type AdminDrugScheduleFilter = 'all' | 'H' | 'H1' | 'X' | 'otc';

export interface AdminDrugItem {
  id: string;
  brand_name: string;
  generic_salt: string;
  strength: string | null;
  dosage_form: string | null;
  manufacturer: string | null;
  schedule: 'H' | 'H1' | 'X' | null;
  source: 'cdci' | 'snomed_ct_india' | 'brand_csv' | 'custom';
  aliases: string[];
}

export interface AdminDrugsResponse {
  ok: true;
  stats: {
    total_drugs: number;
    total_salts: number;
    total_aliases: number;
    schedule_counts: {
      H: number;
      H1: number;
      X: number;
      otc: number;
    };
  };
  items: AdminDrugItem[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

export function getAdminSystemDrugs(params: {
  q?: string;
  schedule?: AdminDrugScheduleFilter;
  page?: number;
  pageSize?: number;
}): Promise<AdminDrugsResponse> {
  const sp = new URLSearchParams();
  if (params.q && params.q.trim()) sp.set('q', params.q.trim());
  if (params.schedule && params.schedule !== 'all') sp.set('schedule', params.schedule);
  if (params.page) sp.set('page', String(params.page));
  if (params.pageSize) sp.set('pageSize', String(params.pageSize));
  const qs = sp.toString();
  return requestJson(`/api/admin/system/drugs${qs ? `?${qs}` : ''}`, { method: 'GET' });
}

export interface AdminAiOpsRun extends AdminEvalRun {
  clinic_id: string;
  clinic_name: string;
  has_report_hash: boolean;
}

export interface AdminAiOpsResponse {
  ok: true;
  summary: {
    total_runs: number;
    passing_runs: number;
    latest_f1: number | null;
    best_f1: number | null;
    total_hallucinated_rows: number;
    latest_passing_run: AdminAiOpsRun | null;
    scribe_live_clinics: number;
    gate_threshold: {
      min_f1: number;
      max_hallucinated_rows: number;
    };
  };
  runs: AdminAiOpsRun[];
  health: {
    data_mode: AdminDataMode;
    scribe_live_clinics: number;
    total_clinics: number;
    pending_requests: number;
    audit_events_count: number;
  };
}

export function getAdminSystemAiOps(): Promise<AdminAiOpsResponse> {
  return requestJson('/api/admin/system/ai-ops', { method: 'GET' });
}
