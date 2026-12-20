import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { livePipelineAdapter, mockPipelineAdapter } from './adapters/pipeline';
import type { ModelAdapter } from './adapters/types';
import { GATE } from './gate';
import { loadCases, loadFormulary, loadMockOutputs } from './load';
import { runEval } from './run';
import { runSelfTest } from './self-test';
import { validateGold } from './validate-gold';
import type { Formulary, GoldCase } from './types';

/*
 * `pnpm evals [--adapter mock|vertex|azure_bedrock] [--json <file>] [--skip-self-test]`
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
    'skip-self-test': { type: 'boolean', default: false },
  },
});

const pct = (x: number): string => `${(x * 100).toFixed(2)}%`;

function makeAdapter(name: string, cases: readonly GoldCase[], formulary: Formulary): ModelAdapter {
  if (name === 'mock') return mockPipelineAdapter(cases, formulary.brands, loadMockOutputs());
  if (process.env.CI) throw new Error('network adapters never run in CI; use --adapter mock');
  if (name === 'vertex' || name === 'azure_bedrock') {
    return livePipelineAdapter(name, formulary.brands);
  }
  throw new Error(`unknown adapter "${name}" (use mock, vertex or azure_bedrock)`);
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
