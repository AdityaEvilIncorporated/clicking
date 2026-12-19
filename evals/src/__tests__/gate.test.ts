import { describe, expect, it } from 'vitest';
import { MockAdapter } from '../adapters/mock';
import { VertexGeminiAdapter } from '../adapters/vertex';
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

describe('vertex adapter', () => {
  it('is Mumbai-only, sends the strict schema, and logs no body on error', async () => {
    const calls: { url: string; body: string }[] = [];
    const fakeFetch = ((url: string, init: { body: string }) => {
      calls.push({ url, body: init.body });
      return Promise.resolve(new Response('{"leak":"transcript"}', { status: 500 }));
    }) as unknown as typeof fetch;
    const adapter = new VertexGeminiAdapter({
      projectId: 'test-project',
      model: 'test-model',
      accessToken: 'not-a-real-token',
      fetchImpl: fakeFetch,
    });
    expect(adapter.network).toBe(true);
    const first = cases[0];
    if (!first) throw new Error('no cases');
    await expect(
      adapter.extract({
        caseId: first.id,
        transcript: first.transcript,
        formulary: formulary.brands,
      }),
    ).rejects.toThrow(/^vertex: HTTP 500 for c001$/);
    expect(calls[0]?.url).toMatch(
      /^https:\/\/asia-south1-aiplatform\.googleapis\.com\/.*\/locations\/asia-south1\//,
    );
    expect(JSON.parse(calls[0]?.body ?? '{}')).toMatchObject({
      generationConfig: { temperature: 0, responseMimeType: 'application/json' },
    });
  });
});
