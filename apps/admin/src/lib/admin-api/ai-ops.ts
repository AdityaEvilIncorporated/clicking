// AI operations and system health (T-039, Stitch b6).
import { requestJson } from './client';
import type { AdminEvalRun } from './common';
import type { AdminDataMode } from './integrations';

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
