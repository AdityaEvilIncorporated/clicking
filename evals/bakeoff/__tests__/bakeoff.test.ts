import { describe, expect, it } from 'vitest';
import { loadCases, loadFormulary } from '../../src/load';
import {
  AzureBedrockFallbackAdapter,
  signAwsBedrockHeaders,
} from '../adapters/azure-bedrock';
import { MockBakeoffAdapter } from '../adapters/mock';
import {
  VertexAudioAdapter,
  buildVertexGenerateContentUrl,
  verifyVertexModelId,
} from '../adapters/vertex-audio';
import { assertIndiaEndpoint, assertSupportedVertexModel } from '../egress';
import {
  formatBenchmarkMarkdown,
  percentile,
  runBakeoffCandidate,
  type BakeoffClipItem,
} from '../metrics';
import { CANDIDATE_PRICING, estimateCostInr } from '../pricing';

describe('T-012 bakeoff India-only egress guard', () => {
  it('allows Vertex Mumbai, Azure centralindia, and AWS Bedrock India', () => {
    expect(
      assertIndiaEndpoint(
        'https://asia-south1-aiplatform.googleapis.com/v1/projects/p/locations/asia-south1/publishers/google/models/gemini-2.5-flash:generateContent',
      ).hostname,
    ).toBe('asia-south1-aiplatform.googleapis.com');

    expect(
      assertIndiaEndpoint('https://clinic.openai.azure.com/openai/deployments/transcribe/audio/transcriptions', {
        azureRegion: 'centralindia',
      }).hostname,
    ).toBe('clinic.openai.azure.com');

    expect(
      assertIndiaEndpoint('https://bedrock-runtime.ap-south-1.amazonaws.com/model/in.anthropic.claude-3-5-haiku/invoke')
        .hostname,
    ).toBe('bedrock-runtime.ap-south-1.amazonaws.com');
  });

  it('blocks non-India AI endpoints and retired Gemini Live audio model', () => {
    expect(() => assertIndiaEndpoint('https://api.openai.com/v1/audio/transcriptions')).toThrow(
      /non-India endpoint blocked/,
    );
    expect(() => assertIndiaEndpoint('https://api.anthropic.com/v1/messages')).toThrow(
      /non-India endpoint blocked/,
    );
    expect(() => assertIndiaEndpoint('https://api.elevenlabs.io/v1/speech-to-text')).toThrow(
      /non-India endpoint blocked/,
    );
    expect(() =>
      assertIndiaEndpoint('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash'),
    ).toThrow(/non-India endpoint blocked/);
    expect(() =>
      assertIndiaEndpoint('https://clinic.openai.azure.com/openai/deployments/x', {
        azureRegion: 'eastus',
      }),
    ).toThrow(/centralindia/);
    expect(() => assertSupportedVertexModel('gemini-live-2.5-flash-native-audio')).toThrow(
      /retired model/,
    );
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

  it('sends inlineData multimodal audio bytes to Vertex asia-south1 without leaking bodies on error', async () => {
    const gold = loadCases()[0];
    if (!gold) throw new Error('expected at least one gold case');

    let capturedUrl = '';
    let capturedBody = '';
    const adapter = new VertexAudioAdapter({
      projectId: 'synthetic-proj',
      model: 'gemini-2.5-flash',
      accessToken: 'fake-token',
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        capturedBody = String(init?.body ?? '');
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(gold.expected) }] } }],
            usageMetadata: { promptTokenCount: 4200, candidatesTokenCount: 280 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });

    const res = await adapter.extractAudio({
      caseId: gold.id,
      audioBytes: new Uint8Array([1, 2, 3, 4]),
      mimeType: 'audio/webm',
      durationSeconds: 120,
      formulary: ['Dolo 650', 'Pan-D'],
    });

    expect(capturedUrl).toBe(buildVertexGenerateContentUrl('synthetic-proj', 'gemini-2.5-flash'));
    expect(capturedBody).toContain('"inlineData"');
    expect(capturedBody).toContain('"mimeType":"audio/webm"');
    expect(res.rawDraft).toEqual(gold.expected);

    const verify = await verifyVertexModelId({
      projectId: 'synthetic-proj',
      model: 'gemini-2.5-flash',
      accessToken: 'fake-token',
      fetchImpl: async () => new Response(JSON.stringify({ candidates: [] }), { status: 200 }),
    });
    expect(verify.ok).toBe(true);
    expect(verify.region).toBe('asia-south1');
  });

  it('runs 2-stage Azure centralindia ASR -> AWS Bedrock India SigV4 LLM fallback', async () => {
    const gold = loadCases()[0];
    if (!gold) throw new Error('expected at least one gold case');

    const calls: string[] = [];
    const adapter = new AzureBedrockFallbackAdapter({
      azureEndpoint: 'https://clinic-eval.openai.azure.com',
      azureApiKey: 'fake-azure-key',
      azureDeployment: 'gpt-4o-transcribe',
      azureRegion: 'centralindia',
      awsRegion: 'ap-south-1',
      awsAccessKeyId: 'AKIAEXAMPLE',
      awsSecretAccessKey: 'SECRETEXAMPLE',
      bedrockModelId: 'in.anthropic.claude-3-5-haiku-20241022-v1:0',
      fetchImpl: async (input, init) => {
        const url = String(input);
        calls.push(url);
        if (url.includes('openai.azure.com')) {
          return new Response(JSON.stringify({ text: 'Doctor: Dolo 650 ek goli teen baar' }), {
            status: 200,
          });
        }
        const headers = init?.headers as Record<string, string>;
        expect(headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\//);
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: JSON.stringify(gold.expected) }],
            usage: { input_tokens: 650, output_tokens: 260 },
          }),
          { status: 200 },
        );
      },
    });

    const result = await adapter.extractAudio({
      caseId: gold.id,
      audioBytes: new Uint8Array([9, 8, 7]),
      mimeType: 'audio/webm',
      durationSeconds: 90,
      formulary: ['Dolo 650'],
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('openai.azure.com');
    expect(calls[1]).toContain('bedrock-runtime.ap-south-1.amazonaws.com');
    expect(result.rawDraft).toEqual(gold.expected);

    const signed = signAwsBedrockHeaders({
      url: new URL('https://bedrock-runtime.ap-south-1.amazonaws.com/model/test/invoke'),
      region: 'ap-south-1',
      body: '{}',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'SECRETEXAMPLE',
      now: new Date('2026-12-20T00:00:00.000Z'),
    });
    expect(signed['x-amz-date']).toBe('20261220T000000Z');
    expect(signed.Authorization).toContain('/20261220/ap-south-1/bedrock/aws4_request');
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
