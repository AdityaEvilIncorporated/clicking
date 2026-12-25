import { describe, expect, it } from 'vitest';
import { parseEvalReport } from '@clinic-os/scribe';
import { MockAdapter } from '../adapters/mock';
import { livePipelineAdapter, mockPipelineAdapter } from '../adapters/pipeline';
import { GATE, evaluateGate } from '../gate';
import { loadCases, loadFormulary, loadMockOutputs } from '../load';
import { runEval } from '../run';
import { plantInventedDose, plantLowRecall, runSelfTest } from '../self-test';

const cases = loadCases();
const formulary = loadFormulary();

describe('gate thresholds', () => {
  it('are 0% hallucinated doses and 92% drug F1 (AGENTS A3)', () => {
    expect(GATE).toEqual({ maxDoseHallucinationRate: 0, minDrugF1: 0.92 });
  });
});

describe('gate self-test', () => {
  it('passes a gold echo and fails every planted defect', async () => {
    const checks = await runSelfTest(cases, formulary);
    expect(checks.map((c) => [c.name, c.ok])).toEqual([
      ['gold echo passes', true],
      ['planted invented dose fails', true],
      ['planted unprescribed drug with dose fails', true],
      ['planted low recall (F1 < 92%) fails', true],
      ['pipeline nulls the planted invented dose', true],
      ['pipeline keeps the patient-mentioned drug out', true],
    ]);
  });

  it('one invented dose in 50 cases is enough to fail', async () => {
    const r = await runEval(new MockAdapter(cases, plantInventedDose(cases)), cases, formulary);
    expect(r.summary.hallucinatedRows).toBe(1);
    expect(r.gate.pass).toBe(false);
  });

  it('planted low recall drops F1 below 92%', async () => {
    const r = await runEval(new MockAdapter(cases, plantLowRecall(cases)), cases, formulary);
    expect(r.summary.drugF1).toBeLessThan(GATE.minDrugF1);
    expect(r.summary.doseHallucinationRate).toBe(0);
    expect(r.gate.failures).toHaveLength(1);
  });

  it('the gate reports each failure', () => {
    const g = evaluateGate({
      cases: 1,
      schemaInvalidCases: 1,
      genericSaltViolations: 1,
      tp: 1,
      fp: 1,
      fn: 1,
      drugPrecision: 0.5,
      drugRecall: 0.5,
      drugF1: 0.5,
      predictedRows: 2,
      hallucinatedRows: 1,
      doseHallucinationRate: 0.5,
      nullCorrectness: 1,
      quoteVerbatimRate: 1,
    });
    expect(g.pass).toBe(false);
    expect(g.failures).toHaveLength(4);
  });
});

describe('CI run (mock adapter)', () => {
  it('passes the gate with recorded outputs and makes no network call', async () => {
    const adapter = new MockAdapter(cases, loadMockOutputs());
    expect(adapter.network).toBe(false);
    const r = await runEval(adapter, cases, formulary);
    expect(r.gate.pass).toBe(true);
    expect(r.summary.fn).toBe(1); // c003 recorded output misses one medicine
    expect(r.summary.drugF1).toBeLessThan(1);
  });
});

describe('scribe pipeline adapter (T-021)', () => {
  it('pnpm evals scores the production pipeline over the mock provider and passes the gate', async () => {
    const adapter = mockPipelineAdapter(cases, formulary.brands, loadMockOutputs());
    expect(adapter.network).toBe(false);
    expect(adapter.id).toBe('pipeline:mock');
    const r = await runEval(adapter, cases, formulary);
    expect(r.gate.pass).toBe(true);
    expect(r.summary.hallucinatedRows).toBe(0);
    expect(r.summary.genericSaltViolations).toBe(0);
  });

  it('turns the raw planted invented dose (which fails the gate) into a passing null', async () => {
    const planted = plantInventedDose(cases);
    const raw = await runEval(new MockAdapter(cases, planted), cases, formulary);
    expect(raw.gate.pass).toBe(false);
    const piped = await runEval(
      mockPipelineAdapter(cases, formulary.brands, planted),
      cases,
      formulary,
    );
    expect(piped.gate.pass).toBe(true);
    expect(piped.summary.hallucinatedRows).toBe(0);
  });

  it('live adapters go through createScribeProvider: refused in AI_MODE=mock', () => {
    expect(() => livePipelineAdapter('vertex', formulary.brands, { AI_MODE: 'mock' })).toThrow(
      /not allowed when AI_MODE=mock/,
    );
  });

  it('vertex runs the same pipeline, Mumbai only, and leaks no body on error', async () => {
    const calls: string[] = [];
    const adapter = livePipelineAdapter(
      'vertex',
      formulary.brands,
      {
        AI_MODE: 'vertex_mumbai',
        GCP_PROJECT_ID: 'test-project',
        VERTEX_MODEL_ID: 'gemini-3.5-flash-lite',
      },
      {
        getVertexAccessToken: () => Promise.resolve('not-a-real-token'),
        sleep: () => Promise.resolve(),
        fetch: (input) => {
          calls.push(String(input instanceof Request ? input.url : input));
          return Promise.resolve(new Response('{"leak":"SYNTHETIC-MARKER"}', { status: 500 }));
        },
      },
    );
    expect(adapter.network).toBe(true);
    expect(adapter.id).toBe('pipeline:vertex');
    const first = cases[0];
    if (!first) throw new Error('no cases');
    const err = await adapter
      .extract({ caseId: first.id, transcript: first.transcript, formulary: formulary.brands })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error).message)).not.toContain('SYNTHETIC-MARKER');
    expect(calls[0]).toMatch(
      /^https:\/\/asia-south1-aiplatform\.googleapis\.com\/.*\/locations\/asia-south1\//,
    );
  });

  it('T-031: parseEvalReport validates pnpm evals --json output, hashes it, and rejects tampered summaries', async () => {
    const adapter = mockPipelineAdapter(cases, formulary.brands, loadMockOutputs());
    const r = await runEval(adapter, cases, formulary);
    const json = JSON.stringify({
      ...r,
      dataset: 'synthetic_gold',
      provider: 'mock',
      aiMode: 'mock',
      pipelineVersion: 'v0.1.0',
    });
    const parsed = await parseEvalReport(json);
    expect(parsed.metrics.cases).toBe(cases.length);
    expect(parsed.metrics.reportSha256).toMatch(/^[0-9a-f]{64}$/);

    const tampered = JSON.parse(json) as { summary: { hallucinatedRows: number } };
    tampered.summary.hallucinatedRows = 99;
    await expect(parseEvalReport(JSON.stringify(tampered))).rejects.toThrow(/do not match/);
    await expect(parseEvalReport('{bad json')).rejects.toThrow(/invalid JSON/);
  });
});
