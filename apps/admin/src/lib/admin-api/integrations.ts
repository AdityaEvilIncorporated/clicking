// Integrations and data mode (T-028, Stitch b6).
import { requestJson } from './client';

export type AdminIntegrationKind =
  'ai' | 'storage' | 'realtime' | 'whatsapp' | 'email' | 'payments';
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
