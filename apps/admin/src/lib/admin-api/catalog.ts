// Plans and dock catalog matrix (T-039, Stitch b5).
import { requestJson } from './client';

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

export function updateAdminPlan(
  planId: string,
  body: { name: string; monthly_price_paise: number; active: boolean },
): Promise<{ ok: true }> {
  return requestJson(`/api/admin/plans/${encodeURIComponent(planId)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

export function copyAdminPlan(
  planId: string,
  body: { key: string; name: string },
): Promise<{ ok: true }> {
  return requestJson(`/api/admin/plans/${encodeURIComponent(planId)}/copy`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}
