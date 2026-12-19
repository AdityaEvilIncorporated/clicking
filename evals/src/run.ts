import { evaluateGate, type GateResult } from './gate';
import { scoreCase, summarize, type CaseScore, type Summary } from './metrics';
import type { ModelAdapter } from './adapters/types';
import type { Formulary, GoldCase } from './types';

export interface EvalReport {
  adapter: string;
  summary: Summary;
  gate: GateResult;
  cases: CaseScore[];
}

/** Runs every case in order (deterministic), scores it and applies the gate. */
export async function runEval(
  adapter: ModelAdapter,
  cases: readonly GoldCase[],
  formulary: Formulary,
): Promise<EvalReport> {
  const scores: CaseScore[] = [];
  for (const gold of cases) {
    let raw: unknown;
    try {
      raw = await adapter.extract({
        caseId: gold.id,
        transcript: gold.transcript,
        formulary: formulary.brands,
      });
    } catch (err) {
      // A failed call is scored as invalid output (it fails the gate); only the message is kept.
      raw = { error: err instanceof Error ? err.message : 'adapter error' };
    }
    scores.push(scoreCase(gold, raw));
  }
  const summary = summarize(scores);
  return { adapter: adapter.id, summary, gate: evaluateGate(summary), cases: scores };
}
