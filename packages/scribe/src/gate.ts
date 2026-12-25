// The per-clinic scribe gate (T-021, AGENTS A3, docs/04 §6). Ambient scribe goes live for a clinic
// only when its LATEST recorded eval run on the owner's clips has 0% hallucinated doses and drug
// F1 ≥ 92% and carries a verified report SHA-256. The control-plane trigger `app.scribe_gate_check`
// enforces the same rule in SQL (control migrations 0007 + 0009), with no super-admin override.
import { z } from 'zod';

export const SCRIBE_GATE = {
  maxDoseHallucinationRate: 0,
  minDrugF1: 0.92,
} as const;

/** Datasets an eval run can be recorded for. Only `owner_clips` can open the gate. */
export const EVAL_DATASETS = ['owner_clips', 'synthetic_gold'] as const;
export type EvalDataset = (typeof EVAL_DATASETS)[number];

/** Providers that may open the gate: real India-resident pipelines, never the mock. */
export const GATE_PROVIDERS = ['vertex', 'azure_bedrock'] as const;

/** On a marked test system a real model through `dev_synthetic` may open it too (control 0024). */
export const TEST_GATE_PROVIDERS = ['gemini_dev', 'vertex', 'azure_bedrock'] as const;

export const EVAL_READINGS = ['one_step', 'text_first'] as const;
export type EvalReading = (typeof EVAL_READINGS)[number];

export const SHA256_HEX = /^[0-9a-f]{64}$/;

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
  reportSha256?: string | null;
  /** The exact model, and whether it read the sound in one step. Needed for `vertex_global`. */
  modelId?: string | null;
  reading?: EvalReading | null;
}

export type GateReason =
  | 'ok'
  | 'no_eval_run'
  | 'not_owner_clips'
  | 'provider_not_allowed'
  | 'missing_report_hash'
  | 'hallucinated_doses'
  | 'drug_f1_below_gate';

export interface GateDecision {
  allowed: boolean;
  reason: GateReason;
  /** Open for made-up speech only: the run did not go through the India pipeline. */
  testOnly: boolean;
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

/**
 * Same rule as the SQL trigger: may the live switch be on, given the clinic's latest run?
 * `testAllowed`: the database is a marked test system in test-data mode (app.scribe_test_allowed).
 */
export function scribeGateDecision(
  latest: EvalRunMetrics | null,
  { testAllowed = false }: { testAllowed?: boolean } = {},
): GateDecision {
  if (latest === null) {
    return {
      allowed: false,
      reason: 'no_eval_run',
      testOnly: false,
      drugF1: null,
      doseHallucinationRate: null,
    };
  }
  const f1 = drugF1(latest.tp, latest.fp, latest.fn);
  const rate = doseHallucinationRate(latest.hallucinatedRows, latest.predictedRows);
  const base = { testOnly: false, drugF1: f1, doseHallucinationRate: rate };
  if (latest.dataset !== 'owner_clips')
    return { allowed: false, reason: 'not_owner_clips', ...base };
  const india =
    latest.aiMode === 'vertex_mumbai' &&
    (GATE_PROVIDERS as readonly string[]).includes(latest.provider);
  const test =
    testAllowed &&
    latest.aiMode === 'dev_synthetic' &&
    (TEST_GATE_PROVIDERS as readonly string[]).includes(latest.provider);
  if (!india && !test) {
    return { allowed: false, reason: 'provider_not_allowed', ...base };
  }
  if (!latest.reportSha256 || !SHA256_HEX.test(latest.reportSha256)) {
    return { allowed: false, reason: 'missing_report_hash', ...base };
  }
  if (latest.hallucinatedRows > 0 || rate > SCRIBE_GATE.maxDoseHallucinationRate) {
    return { allowed: false, reason: 'hallucinated_doses', ...base };
  }
  if (f1 < SCRIBE_GATE.minDrugF1) return { allowed: false, reason: 'drug_f1_below_gate', ...base };
  return { allowed: true, reason: 'ok', ...base, testOnly: !india };
}

/** What the consult screen offers: ambient only when the gate is open and the switch is on. */
export type ConsultScribeMode = 'ambient' | 'dictation_or_manual';

// ───────────── `pnpm evals --json` report validation + SHA-256 (T-031) ─────────────

const CaseScoreReportSchema = z.object({
  caseId: z.string().min(1),
  tp: z.number().int().min(0),
  fp: z.number().int().min(0),
  fn: z.number().int().min(0),
  predictedRows: z.number().int().min(0),
  hallucinatedRows: z.number().int().min(0),
});

export const EvalReportJsonSchema = z.object({
  adapter: z.string().min(1),
  dataset: z.enum(EVAL_DATASETS).optional(),
  provider: z
    .string()
    .regex(/^[a-z][a-z0-9_]{1,30}$/)
    .optional(),
  aiMode: z.enum(['mock', 'dev_synthetic', 'vertex_mumbai', 'vertex_global']).optional(),
  modelId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{1,63}$/)
    .optional(),
  reading: z.enum(EVAL_READINGS).optional(),
  pipelineVersion: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,64}$/)
    .optional(),
  summary: z.object({
    cases: z.number().int().positive(),
    tp: z.number().int().min(0),
    fp: z.number().int().min(0),
    fn: z.number().int().min(0),
    predictedRows: z.number().int().min(0),
    hallucinatedRows: z.number().int().min(0),
  }),
  gate: z.object({
    pass: z.boolean(),
    failures: z.array(z.string()),
  }),
  cases: z.array(CaseScoreReportSchema).min(1),
});

export type EvalReportJson = z.infer<typeof EvalReportJsonSchema>;

function providerFromAdapter(adapter: string): string {
  const clean = adapter.startsWith('pipeline:') ? adapter.slice('pipeline:'.length) : adapter;
  if (/^[a-z][a-z0-9_]{1,30}$/.test(clean)) return clean;
  throw new Error('eval report: invalid adapter provider');
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface ParsedEvalReport {
  metrics: EvalRunMetrics & { reportSha256: string };
  pipelineVersion: string;
}

/**
 * Parses a `pnpm evals --json` report string, checks that summary counts match the per-case
 * breakdown (no hand-edited summary), and computes its SHA-256 hex digest.
 */
export async function parseEvalReport(
  reportJson: string,
  overrides: { dataset?: EvalDataset; pipelineVersion?: string } = {},
): Promise<ParsedEvalReport> {
  let raw: unknown;
  try {
    raw = JSON.parse(reportJson);
  } catch {
    throw new Error('eval report: invalid JSON');
  }
  const parsed = EvalReportJsonSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('eval report: does not match pnpm evals --json schema');
  }
  const r = parsed.data;
  const s = r.summary;
  const sum = (k: 'tp' | 'fp' | 'fn' | 'predictedRows' | 'hallucinatedRows'): number =>
    r.cases.reduce((acc, c) => acc + c[k], 0);
  if (
    r.cases.length !== s.cases ||
    sum('tp') !== s.tp ||
    sum('fp') !== s.fp ||
    sum('fn') !== s.fn ||
    sum('predictedRows') !== s.predictedRows ||
    sum('hallucinatedRows') !== s.hallucinatedRows
  ) {
    throw new Error('eval report: summary counts do not match per-case breakdown');
  }
  if (s.hallucinatedRows > s.predictedRows) {
    throw new Error('eval report: hallucinatedRows exceeds predictedRows');
  }
  const reportSha256 = await sha256Hex(reportJson);
  const provider = r.provider ?? providerFromAdapter(r.adapter);
  const aiMode = r.aiMode ?? 'mock';
  const dataset = overrides.dataset ?? r.dataset ?? 'synthetic_gold';
  const pipelineVersion = overrides.pipelineVersion ?? r.pipelineVersion ?? 'local';
  if (aiMode === 'vertex_global' && (!r.modelId || !r.reading)) {
    throw new Error('eval report: vertex_global needs modelId and reading');
  }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(pipelineVersion)) {
    throw new Error('eval report: invalid pipelineVersion');
  }
  return {
    metrics: {
      dataset,
      provider,
      aiMode,
      cases: s.cases,
      tp: s.tp,
      fp: s.fp,
      fn: s.fn,
      predictedRows: s.predictedRows,
      hallucinatedRows: s.hallucinatedRows,
      reportSha256,
      modelId: r.modelId ?? null,
      reading: r.reading ?? null,
    },
    pipelineVersion,
  };
}
