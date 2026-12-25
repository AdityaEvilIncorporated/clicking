import type { SafetyRules } from '@clinic-os/safety';
import type { EvalDataset, EvalReportJson } from '@clinic-os/scribe';
import { evaluateGate, type GateResult } from '../src/gate';
import {
  scoreCase,
  summarize,
  type CaseScore,
  type EvalSafetyAlert,
  type Summary,
} from '../src/metrics';
import type { GoldCase } from '../src/types';
import type { AudioBakeoffAdapter } from './adapters/types';
import { CANDIDATE_PRICING, DEFAULT_INR_PER_USD, estimateCostInr } from './pricing';
import type { AudioClipCase, BakeoffCandidateId } from './types';

export interface BakeoffClipItem {
  clip: AudioClipCase;
  audioBytes: Uint8Array;
}

export interface BakeoffCandidateReport {
  candidateId: BakeoffCandidateId;
  label: string;
  network: boolean;
  summary: Summary;
  gate: GateResult;
  p50LatencyMs: number;
  p95LatencyMs: number;
  avgCostInr: number;
  p95CostInr: number;
  cases: CaseScore[];
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  const idx = Math.max(0, Math.min(sorted.length - 1, rank));
  return sorted[idx] ?? 0;
}

function toGoldCase(clip: AudioClipCase): GoldCase {
  return {
    id: clip.id,
    synthetic: true,
    title: clip.title,
    specialty: 'gp',
    tags: ['routine'],
    transcript: clip.referenceTranscript ?? [{ speaker: 'doctor', text: clip.title }],
    expected: clip.expected,
  };
}

export async function runBakeoffCandidate(
  adapter: AudioBakeoffAdapter,
  items: readonly BakeoffClipItem[],
  formulary: readonly string[],
  inrPerUsd: number = DEFAULT_INR_PER_USD,
  rules?: SafetyRules,
): Promise<BakeoffCandidateReport> {
  const scores: CaseScore[] = [];
  const latencies: number[] = [];
  const costsInr: number[] = [];
  const pricing = adapter.pricing ?? CANDIDATE_PRICING[adapter.id];

  for (const item of items) {
    const gold = toGoldCase(item.clip);
    let rawDraft: unknown;
    let alerts: readonly EvalSafetyAlert[] = [];
    try {
      const result = await adapter.extractAudio({
        caseId: item.clip.id,
        audioBytes: item.audioBytes,
        mimeType: item.clip.mimeType,
        durationSeconds: item.clip.durationSeconds,
        formulary,
        ...(item.clip.patientAllergies
          ? {
              patient: {
                age_years: null,
                weight_kg: null,
                allergies: item.clip.patientAllergies,
              },
            }
          : {}),
        ...(rules ? { rules } : {}),
      });
      rawDraft = result.rawDraft;
      alerts = result.alerts ?? [];
      latencies.push(result.latencyMs);
      costsInr.push(estimateCostInr(result.usage, pricing, inrPerUsd));
    } catch (err) {
      rawDraft = { error: err instanceof Error ? err.message : 'bakeoff adapter error' };
      latencies.push(0);
      costsInr.push(0);
    }
    scores.push(
      scoreCase(gold, rawDraft, {
        alerts,
        ...(item.clip.expectedFlags ? { expectedFlags: item.clip.expectedFlags } : {}),
        ...(item.clip.notPrescribedMentions
          ? { notPrescribedMentions: item.clip.notPrescribedMentions }
          : {}),
      }),
    );
  }

  const summary = summarize(scores);
  const avgCostInr =
    costsInr.length === 0 ? 0 : costsInr.reduce((acc, v) => acc + v, 0) / costsInr.length;

  return {
    candidateId: adapter.id,
    label: adapter.label,
    network: adapter.network,
    summary,
    gate: evaluateGate(summary),
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
    avgCostInr,
    p95CostInr: percentile(costsInr, 95),
    cases: scores,
  };
}

const GATE_PROVIDER_OF: Record<BakeoffCandidateId, string> = {
  'mock-vertex': 'mock',
  'mock-azure-bedrock': 'mock',
  'gemini-dev': 'gemini_dev',
  'vertex-audio': 'vertex',
  'google-paid': 'vertex',
  'azure-asr-bedrock-llm': 'azure_bedrock',
};

/**
 * Converts a bake-off candidate report into the exact `EvalReportJsonSchema` shape consumed by
 * `pnpm record-eval` (T-021 / T-031 per-clinic scribe gate).
 */
export function toScribeEvalReportJson(
  report: BakeoffCandidateReport,
  opts: {
    dataset: EvalDataset;
    aiMode: 'mock' | 'dev_synthetic' | 'vertex_mumbai' | 'vertex_global';
    /** The model that ran; the paid Google gate wants the same one (T-095). */
    modelId?: string;
    pipelineVersion: string;
  },
): EvalReportJson {
  const provider = GATE_PROVIDER_OF[report.candidateId];
  return {
    adapter: `pipeline:${provider}`,
    dataset: opts.dataset,
    provider,
    aiMode: opts.aiMode,
    ...(opts.modelId ? { modelId: opts.modelId, reading: 'one_step' as const } : {}),
    pipelineVersion: opts.pipelineVersion,
    summary: {
      cases: report.summary.cases,
      tp: report.summary.tp,
      fp: report.summary.fp,
      fn: report.summary.fn,
      predictedRows: report.summary.predictedRows,
      hallucinatedRows: report.summary.hallucinatedRows,
    },
    gate: {
      pass: report.gate.pass,
      failures: [...report.gate.failures],
    },
    cases: report.cases.map((c) => ({
      caseId: c.caseId,
      tp: c.tp,
      fp: c.fp,
      fn: c.fn,
      predictedRows: c.predictedRows,
      hallucinatedRows: c.hallucinatedRows,
    })),
  };
}

export function formatBenchmarkMarkdown(
  reports: readonly BakeoffCandidateReport[],
  meta: {
    dateIso: string;
    clipCount: number;
    mode: 'mock' | 'dev_synthetic' | 'live';
    datasetLabel?: string;
  },
): string {
  const pct = (n: number) => `${(n * 100).toFixed(2)}%`;
  const inr = (n: number) => `₹${n.toFixed(2)}`;
  const ms = (n: number) => `${Math.round(n)} ms`;
  const showFlags = reports.some((r) => (r.summary.expectedFlags ?? 0) > 0);

  const rows = reports.map((r) =>
    [
      r.label,
      r.gate.pass ? 'PASS' : 'FAIL',
      pct(r.summary.drugF1),
      pct(r.summary.doseHallucinationRate),
      pct(r.summary.nullCorrectness),
      ...(showFlags ? [pct(r.summary.flagRecall ?? 1)] : []),
      ms(r.p50LatencyMs),
      ms(r.p95LatencyMs),
      inr(r.avgCostInr),
    ].join(' | '),
  );

  const heading =
    meta.mode === 'live'
      ? 'Live India Endpoints'
      : meta.mode === 'dev_synthetic'
        ? 'AI Studio, synthetic (D-031)'
        : 'Offline Harness Dry-Run';

  const header = [
    'Candidate',
    'Gate',
    'Drug F1',
    'Dose Hallucination',
    'Null-Correctness',
    ...(showFlags ? ['Flag Recall'] : []),
    'p50 Latency',
    'p95 Latency',
    'Avg ₹/consult',
  ];
  const align = [
    ':---',
    ':---:',
    ':---:',
    ':---:',
    ':---:',
    ...(showFlags ? [':---:'] : []),
    ':---:',
    ':---:',
    ':---:',
  ];

  const failureLines: string[] = [];
  for (const r of reports) {
    const failedCases = r.cases.filter(
      (c) =>
        !c.schemaValid ||
        c.genericSaltViolations > 0 ||
        c.hallucinatedRows > 0 ||
        c.fn > 0 ||
        c.fp > 0 ||
        c.missedFlags.length > 0 ||
        c.notPrescribedLeaks > 0,
    );
    if (failedCases.length > 0) {
      failureLines.push(`### Per-Case Failures — ${r.label}`);
      for (const c of failedCases) {
        const parts: string[] = [];
        if (!c.schemaValid) parts.push(`schemaInvalid(${c.schemaError ?? 'invalid'})`);
        if (c.hallucinatedRows > 0) {
          parts.push(
            `doseIssues=[${c.doseIssues.map((d) => `${d.brand}:${d.field}:${d.kind}`).join(', ')}]`,
          );
        }
        if (c.missedBrands.length > 0) parts.push(`missed=[${c.missedBrands.join(', ')}]`);
        if (c.extraBrands.length > 0) parts.push(`extra=[${c.extraBrands.join(', ')}]`);
        if (c.missedFlags.length > 0) parts.push(`missedFlags=[${c.missedFlags.join(', ')}]`);
        if (c.leakedNotPrescribed.length > 0) {
          parts.push(`leakedNotPrescribed=[${c.leakedNotPrescribed.join(', ')}]`);
        }
        failureLines.push(`- \`${c.caseId}\`: ${parts.join('; ')}`);
      }
    }
  }

  return [
    `# ASR/LLM Bake-Off Results (${heading})`,
    '',
    `- **Run date:** ${meta.dateIso}`,
    ...(meta.datasetLabel ? [`- **Dataset:** ${meta.datasetLabel}`] : []),
    `- **Synthetic clips scored:** ${meta.clipCount}`,
    '- **Gate (AGENTS A3):** Drug F1 >= 92.00%, Dose hallucination = 0.00%, 0 schema/salt violations.',
    '',
    `| ${header.join(' | ')} |`,
    `| ${align.join(' | ')} |`,
    ...rows.map((row) => `| ${row} |`),
    ...(failureLines.length > 0 ? ['', ...failureLines] : []),
    '',
  ].join('\n');
}
