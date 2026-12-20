import { z } from 'zod';
import { RxDraftSchema } from '@clinic-os/schemas';
import { SYSTEM_PROMPT } from '../../src/prompt';
import { assertIndiaEndpoint, assertSupportedVertexModel } from '../egress';
import type { AudioBakeoffAdapter, AudioExtractionInput, AudioExtractionResult } from './types';

export const VERTEX_MUMBAI_REGION = 'asia-south1';

export interface VertexAudioConfig {
  projectId: string;
  model: string;
  accessToken: string;
  fetchImpl?: typeof fetch;
}

export function vertexAudioConfigFromEnv(env: NodeJS.ProcessEnv = process.env): VertexAudioConfig {
  const missing = ['GCP_PROJECT_ID', 'VERTEX_MODEL_ID', 'GCP_ACCESS_TOKEN'].filter((k) => !env[k]);
  if (missing.length > 0) {
    throw new Error(`vertex-audio needs env vars: ${missing.join(', ')}`);
  }
  return {
    projectId: env.GCP_PROJECT_ID ?? '',
    model: assertSupportedVertexModel(env.VERTEX_MODEL_ID ?? ''),
    accessToken: env.GCP_ACCESS_TOKEN ?? '',
  };
}

const responseSchema = z.toJSONSchema(RxDraftSchema, { io: 'output', unrepresentable: 'any' });

const VertexAudioResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z.object({ parts: z.array(z.object({ text: z.string().optional() })) }),
      }),
    )
    .min(1),
  usageMetadata: z
    .object({
      promptTokenCount: z.number().nonnegative().optional(),
      candidatesTokenCount: z.number().nonnegative().optional(),
    })
    .optional(),
});

export function buildVertexGenerateContentUrl(projectId: string, model: string): string {
  const checkedModel = assertSupportedVertexModel(model);
  const url =
    `https://${VERTEX_MUMBAI_REGION}-aiplatform.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
    `/locations/${VERTEX_MUMBAI_REGION}/publishers/google/models/${encodeURIComponent(checkedModel)}:generateContent`;
  assertIndiaEndpoint(url);
  return url;
}

/**
 * T-012 Step 1: verify that the configured Gemini 2.5 Flash multimodal model ID
 * responds to generateContent on Vertex AI Mumbai (asia-south1).
 */
export async function verifyVertexModelId(
  cfg: VertexAudioConfig,
): Promise<{ ok: true; region: string; model: string; latencyMs: number }> {
  const model = assertSupportedVertexModel(cfg.model);
  const url = buildVertexGenerateContentUrl(cfg.projectId, model);
  const doFetch = cfg.fetchImpl ?? fetch;
  const started = performance.now();

  const res = await doFetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: 'Reply with OK only.' }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 8 },
    }),
  });

  const latencyMs = Math.round(performance.now() - started);
  if (!res.ok) {
    throw new Error(`vertex verify failed: HTTP ${res.status} for ${model} in ${VERTEX_MUMBAI_REGION}`);
  }
  return { ok: true, region: VERTEX_MUMBAI_REGION, model, latencyMs };
}

export class VertexAudioAdapter implements AudioBakeoffAdapter {
  readonly id = 'vertex-audio' as const;
  readonly label: string;
  readonly network = true;
  private readonly cfg: VertexAudioConfig;

  constructor(cfg: VertexAudioConfig) {
    const model = assertSupportedVertexModel(cfg.model);
    this.cfg = { ...cfg, model };
    this.label = `Vertex asia-south1 (${model})`;
  }

  async extractAudio(input: AudioExtractionInput): Promise<AudioExtractionResult> {
    const url = buildVertexGenerateContentUrl(this.cfg.projectId, this.cfg.model);
    const doFetch = this.cfg.fetchImpl ?? fetch;
    const base64Audio = Buffer.from(input.audioBytes).toString('base64');

    const promptText = [
      'Listen to the attached synthetic OPD consultation audio (English/Hindi/Hinglish).',
      'Return only the structured RxDraft JSON following the system rules (extractive only; null for unspoken fields; generic_salt must be null).',
      `Clinic formulary brands: ${input.formulary.join(', ')}`,
    ].join('\n');

    const started = performance.now();
    const res = await doFetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.cfg.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: { mimeType: input.mimeType, data: base64Audio } },
              { text: promptText },
            ],
          },
        ],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseJsonSchema: responseSchema,
        },
      }),
    });
    const latencyMs = Math.round(performance.now() - started);

    // Status + caseId only: never log body/transcript/audio (AGENTS A1.3).
    if (!res.ok) {
      throw new Error(`vertex-audio: HTTP ${res.status} for ${input.caseId}`);
    }

    const parsed = VertexAudioResponseSchema.parse(await res.json());
    const text = parsed.candidates[0]?.content.parts.map((p) => p.text ?? '').join('') ?? '';
    const rawDraft = JSON.parse(text) as unknown;

    const totalPromptTokens = parsed.usageMetadata?.promptTokenCount ?? 0;
    const estimatedAudioTokens = Math.round(input.durationSeconds * 32);
    const inputTextTokens = Math.max(0, totalPromptTokens - estimatedAudioTokens);
    const outputTextTokens = parsed.usageMetadata?.candidatesTokenCount ?? Math.ceil(text.length / 4);

    return {
      rawDraft,
      latencyMs,
      usage: {
        audioSeconds: input.durationSeconds,
        inputTextTokens,
        outputTextTokens,
      },
    };
  }
}
