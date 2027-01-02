// Overview page.
import { requestJson } from './client';
import type { AdminPlan } from './common';
import type { AdminClinicAccount } from './payments';

export interface AdminOverviewResponse {
  ok: true;
  kpis: {
    total_clinics: number;
    active_clinics: number;
    mrr_paise: number;
    pending_requests: number;
    open_support?: number;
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
  /** Clinics that are closed until AnAtom sets their price, or until their owner agrees. */
  clinics_to_open?: {
    clinic_id: string;
    clinic_name: string;
    waiting_for: 'price' | 'agreement' | 'payment';
  }[];
  /** Clinics with money overdue or due soon. */
  dues?: AdminClinicAccount[];
}

export function getAdminOverview(): Promise<AdminOverviewResponse> {
  return requestJson('/api/admin/overview', { method: 'GET' });
}
