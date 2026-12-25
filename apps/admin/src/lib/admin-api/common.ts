// Types shared by more than one admin section.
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
  ai_mode: 'mock' | 'dev_synthetic' | 'vertex_mumbai' | 'vertex_global';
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
  /** Passed with made-up speech on a test system; it does not count for real patients. */
  test_only?: boolean;
}
