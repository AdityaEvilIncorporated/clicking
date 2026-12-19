import { evaluateGate, type GateResult } from '../src/gate';
import { scoreCase, summarize, type CaseScore, type Summary } from '../src/metrics';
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
): Promise<BakeoffCandidateReport> {
  const scores: CaseScore[] = [];
  const latencies: number[] = [];
  const costsInr: number[] = [];
  const pricing = CANDIDATE_PRICING[adapter.id];

  for (const item of items) {
    const gold = toGoldCase(item.clip);
    let rawDraft: unknown;
    try {
      const result = await adapter.extractAudio({
        caseId: item.clip.id,
        audioBytes: item.audioBytes,
        mimeType: item.clip.mimeType,
        durationSeconds: item.clip.durationSeconds,
        formulary,
      });
      rawDraft = result.rawDraft;
      latencies.push(result.latencyMs);
      costsInr.push(estimateCostInr(result.usage, pricing, inrPerUsd));
    } catch (err) {
      rawDraft = { error: err instanceof Error ? err.message : 'bakeoff adapter error' };
      latencies.push(0);
      costsInr.push(0);
    }
    scores.push(scoreCase(gold, rawDraft));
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

export function formatBenchmarkMarkdown(
  reports: readonly BakeoffCandidateReport[],
  meta: { dateIso: string; clipCount: number; mode: 'mock' | 'live' },
): string {
  const pct = (n: number) => `${(n * 100).toFixed(2)}%`;
  const inr = (n: number) => `₹${n.toFixed(2)}`;
  const ms = (n: number) => `${Math.round(n)} ms`;

  const rows = reports.map((r) =>
    [
      r.label,
      r.gate.pass ? 'PASS' : 'FAIL',
      pct(r.summary.drugF1),
      pct(r.summary.doseHallucinationRate),
      pct(r.summary.nullCorrectness),
      ms(r.p50LatencyMs),
      ms(r.p95LatencyMs),
      inr(r.avgCostInr),
    ].join(' | '),
  );

  return [
    `# ASR/LLM Bake-Off Results (${meta.mode === 'live' ? 'Live India Endpoints' : 'Offline Harness Dry-Run'})`,
    '',
    `- **Run date:** ${meta.dateIso}`,
    `- **Synthetic clips scored:** ${meta.clipCount}`,
    '- **Gate (AGENTS A3):** Drug F1 >= 92.00%, Dose hallucination = 0.00%, 0 schema/salt violations.',
    '',
    '| Candidate | Gate | Drug F1 | Dose Hallucination | Null-Correctness | p50 Latency | p95 Latency | Avg ₹/consult |',
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    ...rows.map((row) => `| ${row} |`),
    '',
  ].join('\n');
}
