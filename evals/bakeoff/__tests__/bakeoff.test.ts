import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { joinWebm, parseEvalReport } from '@clinic-os/scribe';
import { loadCases, loadFormulary } from '../../src/load';
import { MockBakeoffAdapter } from '../adapters/mock';
import { liveCandidate, verifyGeminiDev, verifyVertex } from '../adapters/provider';
import { loadLocalClipItems } from '../cli';
import {
  formatBenchmarkMarkdown,
  percentile,
  runBakeoffCandidate,
  toScribeEvalReportJson,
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
        VERTEX_MODEL_ID: 'gemini-3.5-flash-lite',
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
    // 5,760 audio + 500 text tokens in at $0.30/1M, 300 out at $2.50/1M, Rs 86 a dollar.
    expect(vertexCost).toBeCloseTo(0.226, 3);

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
        VERTEX_MODEL_ID: 'gemini-3.5-flash-lite',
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
        VERTEX_MODEL_ID: 'gemini-3.5-flash-lite',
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
        label: 'Mock: Vertex asia-south1 (gemini-3.5-flash-lite)',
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

    const json = toScribeEvalReportJson(report, {
      dataset: 'synthetic_gold',
      aiMode: 'mock',
      pipelineVersion: 'test-sha',
    });
    const parsed = await parseEvalReport(JSON.stringify(json));
    expect(parsed.metrics.cases).toBe(5);
    expect(parsed.metrics.hallucinatedRows).toBe(0);
    expect(parsed.metrics.reportSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('supports D-031 gemini-dev candidate under AI_MODE=dev_synthetic and refuses under vertex_mumbai', async () => {
    expect(() =>
      liveCandidate('gemini-dev', ['Dolo 650'], {
        AI_MODE: 'vertex_mumbai',
        GCP_PROJECT_ID: 'synthetic-proj',
        VERTEX_MODEL_ID: 'gemini-3.5-flash-lite',
      }),
    ).toThrow(/not allowed when AI_MODE=vertex_mumbai/);

    const gold = loadCases().find((c) => c.id === 'c003');
    if (!gold) throw new Error('expected case c003');
    const transcript = gold.transcript
      .map((t) => `${t.speaker.toUpperCase()}: ${t.text}`)
      .join('\n');

    let step = 0;
    const calledUrls: string[] = [];
    const devAdapter = liveCandidate(
      'gemini-dev',
      loadFormulary().brands,
      {
        AI_MODE: 'dev_synthetic',
        VERTEX_MODEL_ID: 'gemini-3.5-flash-lite',
        GEMINI_DEV_SYNTHETIC_API_KEY: 'synthetic-test-key',
      },
      {
        fetch: (input) => {
          calledUrls.push(urlOf(input));
          step += 1;
          const text = step === 1 ? transcript : JSON.stringify(gold.expected);
          return Promise.resolve(
            new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        },
      },
    );
    expect(devAdapter.label).toBe('AI Studio, synthetic (gemini-3.5-flash-lite)');
    const out = await devAdapter.extractAudio({
      caseId: gold.id,
      audioBytes: new Uint8Array([1, 2, 3]),
      mimeType: 'audio/webm',
      durationSeconds: 90,
      formulary: ['Azithral 500'],
    });
    expect(out.rawDraft).toEqual(gold.expected);
    expect(calledUrls.every((u) => u.includes('generativelanguage.googleapis.com'))).toBe(true);

    const verified = await verifyGeminiDev(
      {
        AI_MODE: 'dev_synthetic',
        VERTEX_MODEL_ID: 'gemini-3.5-flash-lite',
        GEMINI_DEV_SYNTHETIC_API_KEY: 'synthetic-test-key',
      },
      {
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
    expect(verified.ok).toBe(true);
    expect(verified.providerId).toContain('gemini_dev');
  });

  it('loadLocalClipItems skips manifest.json and loads cNNN.json clip files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bakeoff-clips-'));
    try {
      const gold = loadCases()[0];
      if (!gold) throw new Error('expected at least one gold case');
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ unrelated: true }));
      writeFileSync(join(dir, `${gold.id}.webm`), new Uint8Array([1, 2, 3]));
      writeFileSync(
        join(dir, `${gold.id}.json`),
        JSON.stringify({
          id: gold.id,
          synthetic: true,
          title: gold.title,
          audioFile: `${gold.id}.webm`,
          mimeType: 'audio/webm',
          durationSeconds: 45,
          expected: gold.expected,
        }),
      );
      const items = loadLocalClipItems(dir);
      expect(items).toHaveLength(1);
      expect(items[0]?.clip.id).toBe(gold.id);
      expect(items[0]?.audioBytes).toHaveLength(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a clip in 10-second pieces is joined as the server joins it (T-125)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bakeoff-pieces-'));
    try {
      const gold = loadCases()[0];
      if (!gold) throw new Error('expected at least one gold case');
      const pieces = [0, 1, 2].map(
        (n) =>
          new Uint8Array(
            readFileSync(
              new URL(`../../../packages/scribe/test/fixtures/piece-${n}.webm`, import.meta.url),
            ),
          ),
      );
      pieces.forEach((bytes, n) => writeFileSync(join(dir, `p${n}.webm`), bytes));
      writeFileSync(
        join(dir, `${gold.id}.json`),
        JSON.stringify({
          id: gold.id,
          synthetic: true,
          title: gold.title,
          audioFile: ['p0.webm', 'p1.webm', 'p2.webm'],
          mimeType: 'audio/webm',
          durationSeconds: 3,
          expected: gold.expected,
        }),
      );
      expect(loadLocalClipItems(dir)[0]?.audioBytes).toEqual(joinWebm(pieces));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
