import { AiError, type FetchLike, type ModelUsage } from '@clinic-os/station/ai';
import type { ModelAdapter } from './adapters/types';
import type { GeminiPrice } from './pricing';
import { runEval, type EvalReport } from './run';
import type { Formulary, GoldCase } from './types';

/*
 * `pnpm evals --models a,b` (T-067): the same cases, pipeline and gate for several model ids, in one
 * table. Holds counts and error labels only, never transcripts or drafts (A1.3).
 */

export interface ModelComparison {
  model: string;
  report: EvalReport;
  /** Averages per consultation; null when the provider reported no tokens (the mock). */
  inputTokens: number | null;
  outputTokens: number | null;
  costInr: number | null;
  /** Failed calls by reason, e.g. "HTTP 404". These also count as invalid outputs. */
  errors: Record<string, number>;
}

export interface CompareResult {
  results: ModelComparison[];
  spentInr: number;
  /** Set when the cost limit stopped the run: that model's half-finished scores are dropped. */
  stoppedAt: string | null;
}

export interface CompareOptions {
  models: readonly string[];
  cases: readonly GoldCase[];
  formulary: Formulary;
  /** Called once per model; the adapter must pass each call's token counts to `onUsage`. */
  adapterFor: (model: string, onUsage: (usage: ModelUsage) => void) => ModelAdapter;
  priceOf: (model: string) => GeminiPrice;
  inrPerUsd: number;
  /** Stop once this many rupees are spent. Checked before each case. */
  maxInr: number;
}

class CostLimitReached extends Error {}

/** Splits `--models a,b`, dropping blanks and repeats. */
export function parseModelList(raw: string): string[] {
  const models = [...new Set(raw.split(',').map((m) => m.trim()))].filter((m) => m !== '');
  if (models.length === 0) throw new Error('--models needs at least one model id');
  return models;
}

export async function compareModels(opts: CompareOptions): Promise<CompareResult> {
  // Everything that can be refused is refused here, before the first paid call.
  const runs = opts.models.map((model) => {
    const usage = { input: 0, output: 0, calls: 0 };
    const adapter = opts.adapterFor(model, (u) => {
      usage.input += u.inputTokens;
      usage.output += u.outputTokens;
      usage.calls += 1;
    });
    const price = adapter.network ? opts.priceOf(model) : null;
    const cost = (): number =>
      price
        ? ((usage.input * price.textInput + usage.output * price.output) / 1_000_000) *
          opts.inrPerUsd
        : 0;
    return { model, usage, adapter, cost };
  });

  const results: ModelComparison[] = [];
  let spentInr = 0;
  for (const { model, usage, adapter, cost } of runs) {
    const errors: Record<string, number> = {};
    let limitReached = false;
    const report = await runEval(
      {
        id: adapter.id,
        network: adapter.network,
        async extract(input) {
          if (limitReached || spentInr + cost() >= opts.maxInr) {
            limitReached = true;
            throw new CostLimitReached('cost limit reached');
          }
          const callsBefore = usage.calls;
          try {
            const out = await adapter.extract(input);
            if (adapter.network && usage.calls === callsBefore) {
              throw new AiError('provider', 'no token counts in the answer');
            }
            return out;
          } catch (err) {
            // AiError messages are free of content by design; anything else is only named.
            const reason =
              err instanceof AiError ? err.message.replace(`${adapter.id}: `, '') : 'network error';
            errors[reason] = (errors[reason] ?? 0) + 1;
            throw err;
          }
        },
      },
      opts.cases,
      opts.formulary,
    );
    spentInr += cost();
    if (limitReached) return { results, spentInr, stoppedAt: model };
    const n = opts.cases.length;
    const counted = usage.calls > 0;
    results.push({
      model,
      report,
      inputTokens: counted ? usage.input / n : null,
      outputTokens: counted ? usage.output / n : null,
      costInr: counted ? cost() / n : null,
      errors,
    });
  }
  return { results, spentInr, stoppedAt: null };
}

const pct = (x: number): string => `${(x * 100).toFixed(2)}%`;

export function formatComparison(results: readonly ModelComparison[]): string {
  const rows = [
    [
      'model',
      'gate',
      'drug F1',
      'hallucinated doses',
      'null-correct',
      'invalid',
      'tokens in',
      'tokens out',
      'Rs/consult',
    ],
    ...results.map((r) => {
      const s = r.report.summary;
      return [
        r.model,
        r.report.gate.pass ? 'PASS' : 'FAIL',
        pct(s.drugF1),
        `${pct(s.doseHallucinationRate)} (${s.hallucinatedRows}/${s.predictedRows})`,
        pct(s.nullCorrectness),
        String(s.schemaInvalidCases),
        r.inputTokens === null ? 'n/a' : String(Math.round(r.inputTokens)),
        r.outputTokens === null ? 'n/a' : String(Math.round(r.outputTokens)),
        r.costInr === null ? 'n/a' : r.costInr.toFixed(3),
      ];
    }),
  ];
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  const line = (r: readonly string[]): string =>
    `| ${r.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join(' | ')} |`;
  const [head = [], ...body] = rows;
  return [
    line(head),
    `| ${widths.map((w) => '-'.repeat(w)).join(' | ')} |`,
    ...body.map(line),
  ].join('\n');
}

const RETRY_STATUS = new Set([429, 503]);
const MAX_RETRIES = 5;

/**
 * Waits and retries when Google says "too many requests" or "busy". Without this a rate limit would
 * be scored as a bad answer. Google does not charge for refused requests.
 */
export function retryingFetch(
  base: FetchLike = fetch,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): FetchLike {
  return async (input, init) => {
    for (let attempt = 0; ; attempt += 1) {
      const res = await base(input, init);
      if (!RETRY_STATUS.has(res.status) || attempt === MAX_RETRIES) return res;
      const after = Number(res.headers.get('retry-after') ?? '');
      await sleep(Math.min(60_000, after > 0 ? after * 1000 : 2000 * 2 ** attempt));
    }
  };
}
