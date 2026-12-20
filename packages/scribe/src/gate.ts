// The per-clinic scribe gate (T-021, AGENTS A3, docs/04 §6). Ambient scribe goes live for a clinic
// only when its LATEST recorded eval run on the owner's clips has 0% hallucinated doses and drug
// F1 ≥ 92%. The control-plane trigger `app.scribe_gate_check` enforces the same rule in SQL
// (control migration 0007), with no super-admin override. Change only by a DECISIONS.md entry.

export const SCRIBE_GATE = {
  maxDoseHallucinationRate: 0,
  minDrugF1: 0.92,
} as const;

/** Datasets an eval run can be recorded for. Only `owner_clips` can open the gate. */
export const EVAL_DATASETS = ['owner_clips', 'synthetic_gold'] as const;
export type EvalDataset = (typeof EVAL_DATASETS)[number];

/** Providers that may open the gate: real India-resident pipelines, never the mock. */
export const GATE_PROVIDERS = ['vertex', 'azure_bedrock'] as const;

/** The numbers an eval run stores (no transcripts, drafts or case text: no PHI). */
export interface EvalRunMetrics {
  dataset: EvalDataset;
  provider: string;
  aiMode: string;
  cases: number;
  tp: number;
  fp: number;
  fn: number;
  predictedRows: number;
  hallucinatedRows: number;
}

export type GateReason =
  | 'ok'
  | 'no_eval_run'
  | 'not_owner_clips'
  | 'provider_not_allowed'
  | 'hallucinated_doses'
  | 'drug_f1_below_gate';

export interface GateDecision {
  allowed: boolean;
  reason: GateReason;
  drugF1: number | null;
  doseHallucinationRate: number | null;
}

/** Micro F1 as the evals compute it (`2tp / (2tp + fp + fn)`; 1 when there is nothing to find). */
export function drugF1(tp: number, fp: number, fn: number): number {
  const den = 2 * tp + fp + fn;
  return den === 0 ? 1 : (2 * tp) / den;
}

export function doseHallucinationRate(hallucinatedRows: number, predictedRows: number): number {
  return predictedRows === 0 ? 0 : hallucinatedRows / predictedRows;
}

/** Same rule as the SQL trigger: may the live switch be on, given the clinic's latest run? */
export function scribeGateDecision(latest: EvalRunMetrics | null): GateDecision {
  if (latest === null) {
    return { allowed: false, reason: 'no_eval_run', drugF1: null, doseHallucinationRate: null };
  }
  const f1 = drugF1(latest.tp, latest.fp, latest.fn);
  const rate = doseHallucinationRate(latest.hallucinatedRows, latest.predictedRows);
  const base = { drugF1: f1, doseHallucinationRate: rate };
  if (latest.dataset !== 'owner_clips')
    return { allowed: false, reason: 'not_owner_clips', ...base };
  if (
    !(GATE_PROVIDERS as readonly string[]).includes(latest.provider) ||
    latest.aiMode !== 'vertex_mumbai'
  ) {
    return { allowed: false, reason: 'provider_not_allowed', ...base };
  }
  if (latest.hallucinatedRows > 0 || rate > SCRIBE_GATE.maxDoseHallucinationRate) {
    return { allowed: false, reason: 'hallucinated_doses', ...base };
  }
  if (f1 < SCRIBE_GATE.minDrugF1) return { allowed: false, reason: 'drug_f1_below_gate', ...base };
  return { allowed: true, reason: 'ok', ...base };
}

/** What the consult screen offers: ambient only when the gate is open and the switch is on. */
export type ConsultScribeMode = 'ambient' | 'dictation_or_manual';
