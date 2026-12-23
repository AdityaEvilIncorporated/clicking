// Scribe eval run metrics and the live-gate verdict, shared by several admin sections.

export function evalRunSummary(r: {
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
  report_sha256?: string | null;
  recorded_at: string;
}) {
  const denom = 2 * r.tp + r.fp + r.fn;
  const f1 = denom === 0 ? 1 : (2 * r.tp) / denom;
  const hasReportHash = Boolean(r.report_sha256 && /^[0-9a-f]{64}$/.test(r.report_sha256));
  const passes_gate =
    r.dataset === 'owner_clips' &&
    (r.provider === 'vertex' || r.provider === 'azure_bedrock') &&
    r.ai_mode === 'vertex_mumbai' &&
    r.hallucinated_rows === 0 &&
    hasReportHash &&
    f1 >= 0.92;
  return { ...r, f1, passes_gate };
}
