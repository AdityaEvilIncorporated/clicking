import { describe, expect, it } from 'vitest';
import { loadCases, loadFormulary } from '../../src/load';
import { MockBakeoffAdapter } from '../adapters/mock';
import { liveCandidate, verifyVertex } from '../adapters/provider';
import {
  formatBenchmarkMarkdown,
  percentile,
  runBakeoffCandidate,
  type BakeoffClipItem,
} from '../metrics';
import { CANDIDATE_PRICING, estimateCostInr } from '../pricing';

const urlOf = (input: string | URL | Request): string =>
  input instanceof Request ? input.url : String(input);

describe('T-012 bakeoff goes through the T-019 provider factory (egress.ts retired)', () => {
  it('refuses live candidates in AI_MODE=mock and non-India settings', () => {
    expect(() => liveCandidate('vertex-audio', ['Dolo 650'], { AI_MODE: 'mock' })).toThrow(
      /not allowed when AI_MODE=mock/,
    );
    expect(() =>
      liveCandidate('vertex-audio', ['Dolo 650'], {
        AI_MODE: 'vertex_mumbai',
        GCP_PROJECT_ID: 'synthetic-proj',
        VERTEX_MODEL_ID: 'gemini-2.5-flash',
        GCP_LOCATION: 'us-central1',
        GCP_ACCESS_TOKEN: 'fake',
      }),
    ).toThrow(/asia-south1/);
    expect(() =>
      liveCandidate('vertex-audio', ['Dolo 650'], {
        AI_MODE: 'vertex_mumbai',
        GCP_PROJECT_ID: 'synthetic-proj',
        VERTEX_MODEL_ID: 'gemini-live-2.5-flash-native-audio',
        GCP_ACCESS_TOKEN: 'fake',
      }),
    ).toThrow();
  });
});

describe('T-012 bakeoff adapters, pricing, and runner', () => {
  it('computes p50/p95 latencies and transparent INR/consult cost', () => {
    expect(percentile([1200, 3400, 2100, 5000, 2800], 50)).toBe(2800);
    expect(percentile([1200, 3400, 2100, 5000, 2800], 95)).toBe(5000);

    const vertexCost = estimateCostInr(
      { audioSeconds: 180, inputTextTokens: 500, outputTextTokens: 300 },
      CANDIDATE_PRICING['vertex-audio'],
      86,
    );
    expect(vertexCost).toBeGreaterThan(0.3);
    expect(vertexCost).toBeLessThan(1.2);

    const fallbackCost = estimateCostInr(
      { audioSeconds: 180, inputTextTokens: 900, outputTextTokens: 300 },
      CANDIDATE_PRICING['azure-asr-bedrock-llm'],
      86,
    );
    expect(fallbackCost).toBeGreaterThan(vertexCost);
  });

  it('vertex candidate: audio → Vertex asia-south1 transcribe + extract → scribe pipeline', async () => {
    const gold = loadCases().find((c) => c.id === 'c003');
    if (!gold) throw new Error('expected case c003');
    const transcript = gold.transcript
      .map((t) => `${t.speaker.toUpperCase()}: ${t.text}`)
      .join('\n');
    const calls: string[] = [];
    let n = 0;
    const adapter = liveCandidate(
      'vertex-audio',
      loadFormulary().brands,
      {
        AI_MODE: 'vertex_mumbai',
        GCP_PROJECT_ID: 'synthetic-proj',
        VERTEX_MODEL_ID: 'gemini-2.5-flash',
      },
      {
        getVertexAccessToken: () => Promise.resolve('fake-token'),
        fetch: (input, init) => {
          calls.push(urlOf(input));
          n += 1;
          const text = n === 1 ? transcript : JSON.stringify(gold.expected);
          if (n === 1) expect(String(init?.body ?? '')).toContain('"inlineData"');
          return Promise.resolve(
            new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        },
      },
    );
    const res = await adapter.extractAudio({
      caseId: gold.id,
      audioBytes: new Uint8Array([1, 2, 3, 4]),
      mimeType: 'audio/webm',
      durationSeconds: 120,
      formulary: ['Azithral 500'],
    });
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c).toMatch(
        /^https:\/\/asia-south1-aiplatform\.googleapis\.com\/.*\/locations\/asia-south1\//,
      );
    }
    expect(res.rawDraft).toEqual(gold.expected);
    expect(res.usage.audioSeconds).toBe(120);

    const verify = await verifyVertex(
      {
        AI_MODE: 'vertex_mumbai',
        GCP_PROJECT_ID: 'synthetic-proj',
        VERTEX_MODEL_ID: 'gemini-2.5-flash',
      },
      {
        getVertexAccessToken: () => Promise.resolve('fake-token'),
        fetch: () =>
          Promise.resolve(
            new Response(
              JSON.stringify({
                candidates: [
                  {
                    content: {
                      parts: [{ text: JSON.stringify({ ...gold.expected, medications: [] }) }],
                    },
                  },
                ],
              }),
              { status: 200 },
            ),
          ),
      },
    );
    expect(verify.ok).toBe(true);
  });

  it('scores mock candidates with T-007 gate and renders a Markdown benchmark table', async () => {
    const cases = loadCases().slice(0, 5);
    const formulary = loadFormulary();
    const items: BakeoffClipItem[] = cases.map((gc) => ({
      clip: {
        id: gc.id,
        synthetic: true,
        title: gc.title,
        audioFile: `${gc.id}.webm`,
        mimeType: 'audio/webm',
        durationSeconds: 120,
        expected: gc.expected,
        referenceTranscript: gc.transcript,
      },
      audioBytes: new Uint8Array(0),
    }));
    const expectedMap = new Map(cases.map((gc) => [gc.id, gc.expected]));

    const report = await runBakeoffCandidate(
      new MockBakeoffAdapter({
        id: 'mock-vertex',
        label: 'Mock: Vertex asia-south1 (gemini-2.5-flash)',
        baseLatencyMs: 2400,
        expectedByCaseId: expectedMap,
      }),
      items,
      formulary.brands,
    );

    expect(report.gate.pass).toBe(true);
    expect(report.summary.doseHallucinationRate).toBe(0);
    expect(report.summary.drugF1).toBe(1);
    expect(report.p95LatencyMs).toBeGreaterThanOrEqual(report.p50LatencyMs);

    const md = formatBenchmarkMarkdown([report], {
      dateIso: '2026-12-20',
      clipCount: items.length,
      mode: 'mock',
    });
    expect(md).toContain('Drug F1');
    expect(md).toContain('p95 Latency');
    expect(md).toContain('Avg ₹/consult');
    expect(md).toContain('PASS');
  });
});
