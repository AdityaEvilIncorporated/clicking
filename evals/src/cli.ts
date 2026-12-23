import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { ModelUsage } from '@clinic-os/station/ai';
import { livePipelineAdapter, mockPipelineAdapter } from './adapters/pipeline';
import type { ModelAdapter } from './adapters/types';
import { compareModels, formatComparison, parseModelList, retryingFetch } from './compare';
import { GATE } from './gate';
import { loadCases, loadFormulary, loadMockOutputs } from './load';
import { geminiPrice, inrPerUsdFromEnv } from './pricing';
import { runEval } from './run';
import { runSelfTest } from './self-test';
import { validateGold } from './validate-gold';
import type { Formulary, GoldCase } from './types';

/*
 * `pnpm evals [--adapter mock|gemini_dev|vertex|azure_bedrock] [--json <file>] [--skip-self-test]`
 * `pnpm evals --adapter gemini_dev --models <id>,<id> [--max-inr 300]` compares model ids (T-067).
 * Every adapter runs the production scribe pipeline (@clinic-os/scribe, T-021) on a provider
 * from createScribeProvider (T-019); `mock` = AI_MODE=mock replaying recorded outputs.
 * Exit 0 only if the gold set is valid, the self-test proves the gate, and the gate passes.
 * Prints case ids and numbers only: never transcripts or drafts (A1.3).
 */

const { values } = parseArgs({
  options: {
    adapter: { type: 'string', default: 'mock' },
    dataset: { type: 'string', default: 'synthetic_gold' },
    'pipeline-version': { type: 'string' },
    json: { type: 'string' },
    models: { type: 'string' },
    'max-inr': { type: 'string', default: '300' },
    'skip-self-test': { type: 'boolean', default: false },
  },
});

const pct = (x: number): string => `${(x * 100).toFixed(2)}%`;

function makeAdapter(
  name: string,
  cases: readonly GoldCase[],
  formulary: Formulary,
  model?: string,
  onUsage?: (usage: ModelUsage) => void,
): ModelAdapter {
  if (name === 'mock') return mockPipelineAdapter(cases, formulary.brands, loadMockOutputs());
  if (process.env.CI) throw new Error('network adapters never run in CI; use --adapter mock');
  if (name === 'gemini_dev' || name === 'vertex' || name === 'azure_bedrock') {
    if (model !== undefined && name === 'azure_bedrock') {
      throw new Error('--models compares Google models: use --adapter gemini_dev or vertex');
    }
    return livePipelineAdapter(
      name,
      formulary.brands,
      model === undefined ? process.env : { ...process.env, VERTEX_MODEL_ID: model },
      { fetch: retryingFetch(), ...(onUsage ? { onUsage } : {}) },
    );
  }
  throw new Error(`unknown adapter "${name}" (use mock, gemini_dev, vertex or azure_bedrock)`);
}

async function runComparison(
  rawModels: string,
  cases: readonly GoldCase[],
  formulary: Formulary,
): Promise<number> {
  const maxInr = Number(values['max-inr']);
  if (!Number.isFinite(maxInr) || maxInr <= 0) throw new Error('--max-inr must be above 0');
  const { results, spentInr, stoppedAt } = await compareModels({
    models: parseModelList(rawModels),
    cases,
    formulary,
    adapterFor: (model, onUsage) => makeAdapter(values.adapter, cases, formulary, model, onUsage),
    priceOf: geminiPrice,
    inrPerUsd: inrPerUsdFromEnv(process.env),
    maxInr,
  });

  console.log(
    `\nevals: ${cases.length} made-up consultations per model, adapter ${values.adapter}`,
  );
  if (values.adapter === 'mock') {
    console.log(
      '  mock replays the same recorded answers for every id: this only checks the command',
    );
  }
  console.log(formatComparison(results));
  for (const r of results) {
    for (const [reason, n] of Object.entries(r.errors)) {
      console.log(`  ${r.model}: ${n} failed: ${reason}`);
    }
  }
  if (values.adapter !== 'mock') {
    console.log(`  spent about Rs ${spentInr.toFixed(2)} at list price, before tax and credits`);
  }
  if (values.json) {
    writeFileSync(
      values.json,
      `${JSON.stringify({ comparison: results, spentInr, stoppedAt }, null, 2)}\n`,
    );
  }
  if (stoppedAt !== null) {
    console.error(`\nevals: STOPPED at the Rs ${maxInr} limit during ${stoppedAt} (not scored)`);
    return 1;
  }
  const failed = results.filter((r) => !r.report.gate.pass).map((r) => r.model);
  if (failed.length > 0) {
    console.error(`\nevals: GATE FAILED for ${failed.join(', ')}`);
    return 1;
  }
  console.log('\nevals: GATE PASSED for every model');
  return 0;
}

async function main(): Promise<number> {
  const cases = loadCases();
  const formulary: Formulary = loadFormulary();

  const goldErrors = validateGold(cases, formulary);
  if (goldErrors.length > 0) {
    console.error(`evals: gold set invalid (${goldErrors.length} problems):`);
    for (const e of goldErrors) console.error(`  - ${e}`);
    return 1;
  }
  console.log(`evals: gold set OK (${cases.length} synthetic cases)`);

  if (!values['skip-self-test']) {
    const checks = await runSelfTest(cases, formulary);
    for (const c of checks)
      console.log(`  self-test ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`);
    if (checks.some((c) => !c.ok)) {
      console.error('evals: self-test failed, the gate cannot be trusted');
      return 1;
    }
  }

  if (values.models !== undefined) return runComparison(values.models, cases, formulary);

  const adapter = makeAdapter(values.adapter, cases, formulary);
  if (adapter.network && process.env.CI) {
    console.error('evals: network adapters never run in CI; use --adapter mock');
    return 1;
  }

  const report = await runEval(adapter, cases, formulary);
  const s = report.summary;
  console.log(`\nevals: adapter ${report.adapter}`);
  console.log(
    `  drug F1            ${pct(s.drugF1)}  (P ${pct(s.drugPrecision)}, R ${pct(s.drugRecall)}; tp ${s.tp} fp ${s.fp} fn ${s.fn})  gate >= ${pct(GATE.minDrugF1)}`,
  );
  console.log(
    `  dose hallucination ${pct(s.doseHallucinationRate)}  (${s.hallucinatedRows}/${s.predictedRows} rows)  gate <= ${pct(GATE.maxDoseHallucinationRate)}`,
  );
  console.log(`  null-correctness   ${pct(s.nullCorrectness)}`);
  console.log(`  quote verbatim     ${pct(s.quoteVerbatimRate)}`);
  console.log(
    `  invalid outputs    ${s.schemaInvalidCases}   generic_salt set: ${s.genericSaltViolations}`,
  );
  for (const c of report.cases) {
    const notes = [
      c.schemaValid ? '' : `invalid: ${c.schemaError ?? ''}`,
      c.missedBrands.length ? `missed ${c.missedBrands.join(', ')}` : '',
      c.extraBrands.length ? `extra ${c.extraBrands.join(', ')}` : '',
      ...c.doseIssues.map((d) => `${d.kind} ${d.field} on ${d.brand}`),
    ].filter(Boolean);
    if (notes.length) console.log(`  ${c.caseId}: ${notes.join('; ')}`);
  }

  if (values.json) {
    const dataset = values.dataset === 'owner_clips' ? 'owner_clips' : 'synthetic_gold';
    const aiMode = values.adapter === 'mock' ? 'mock' : (process.env.AI_MODE ?? 'mock');
    const pipelineVersion =
      values['pipeline-version'] ?? process.env.GITHUB_SHA?.slice(0, 12) ?? 'local';
    const output = {
      ...report,
      dataset,
      provider: values.adapter,
      aiMode,
      pipelineVersion,
    };
    writeFileSync(values.json, `${JSON.stringify(output, null, 2)}\n`);
  }

  if (!report.gate.pass) {
    console.error(
      `\nevals: GATE FAILED\n${report.gate.failures.map((f) => `  - ${f}`).join('\n')}`,
    );
    return 1;
  }
  console.log('\nevals: GATE PASSED');
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(`evals: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  },
);
