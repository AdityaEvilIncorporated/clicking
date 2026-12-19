import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { MockAdapter } from './adapters/mock';
import type { ModelAdapter } from './adapters/types';
import { VertexGeminiAdapter, vertexConfigFromEnv } from './adapters/vertex';
import { GATE } from './gate';
import { loadCases, loadFormulary, loadMockOutputs } from './load';
import { runEval } from './run';
import { runSelfTest } from './self-test';
import { validateGold } from './validate-gold';
import type { Formulary, GoldCase } from './types';

/*
 * `pnpm evals [--adapter mock|vertex] [--json <file>] [--skip-self-test]`
 * Exit 0 only if the gold set is valid, the self-test proves the gate, and the gate passes.
 * Prints case ids and numbers only: never transcripts or drafts (A1.3).
 */

const { values } = parseArgs({
  options: {
    adapter: { type: 'string', default: 'mock' },
    json: { type: 'string' },
    'skip-self-test': { type: 'boolean', default: false },
  },
});

const pct = (x: number): string => `${(x * 100).toFixed(2)}%`;

function makeAdapter(name: string, cases: readonly GoldCase[]): ModelAdapter {
  if (name === 'mock') return new MockAdapter(cases, loadMockOutputs());
  if (name === 'vertex') return new VertexGeminiAdapter(vertexConfigFromEnv());
  throw new Error(`unknown adapter "${name}" (use mock or vertex)`);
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

  const adapter = makeAdapter(values.adapter, cases);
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

  if (values.json) writeFileSync(values.json, `${JSON.stringify(report, null, 2)}\n`);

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
