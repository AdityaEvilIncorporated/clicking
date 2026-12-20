import { z } from 'zod';
import { RxDraftSchema } from '@clinic-os/schemas';
import { SYSTEM_PROMPT, buildUserPrompt } from '../prompt';
import type { ExtractionInput, ModelAdapter } from './types';

/*
 * Gemini on Vertex AI, Mumbai only (AGENTS A1.4). Manual runs only; never in CI.
 * Synthetic cases only (D-004). Reads names from the environment, never from files:
 *   GCP_PROJECT_ID   — the Vertex project
 *   VERTEX_MODEL_ID  — model id, e.g. a Gemini 2.5 Flash id (not hard-coded, L-008)
 *   GCP_ACCESS_TOKEN — short-lived token: GCP_ACCESS_TOKEN=$(gcloud auth print-access-token)
 */

export const VERTEX_REGION = 'asia-south1';

export interface VertexConfig {
  projectId: string;
  model: string;
  accessToken: string;
  fetchImpl?: typeof fetch;
}

export function vertexConfigFromEnv(env: NodeJS.ProcessEnv = process.env): VertexConfig {
  const missing = ['GCP_PROJECT_ID', 'VERTEX_MODEL_ID', 'GCP_ACCESS_TOKEN'].filter((k) => !env[k]);
  if (missing.length > 0) {
    throw new Error(`vertex adapter needs env vars: ${missing.join(', ')}`);
  }
  return {
    projectId: env.GCP_PROJECT_ID ?? '',
    model: env.VERTEX_MODEL_ID ?? '',
    accessToken: env.GCP_ACCESS_TOKEN ?? '',
  };
}

const responseSchema = z.toJSONSchema(RxDraftSchema, { io: 'output', unrepresentable: 'any' });

const VertexResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z.object({ parts: z.array(z.object({ text: z.string().optional() })) }),
      }),
    )
    .min(1),
});

export class VertexGeminiAdapter implements ModelAdapter {
  readonly network = true;
  readonly id: string;
  private readonly cfg: VertexConfig;

  constructor(cfg: VertexConfig) {
    this.cfg = cfg;
    this.id = `vertex:${cfg.model}`;
  }

  async extract(input: ExtractionInput): Promise<unknown> {
    const { projectId, model, accessToken } = this.cfg;
    const url =
      `https://${VERTEX_REGION}-aiplatform.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
      `/locations/${VERTEX_REGION}/publishers/google/models/${encodeURIComponent(model)}:generateContent`;
    const doFetch = this.cfg.fetchImpl ?? fetch;
    const res = await doFetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: buildUserPrompt(input) }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseJsonSchema: responseSchema,
        },
      }),
    });
    // Status only: never log the body, it may echo the transcript (A1.3).
    if (!res.ok) throw new Error(`vertex: HTTP ${res.status} for ${input.caseId}`);
    const body = VertexResponseSchema.parse(await res.json());
    const text = body.candidates[0]?.content.parts.map((p) => p.text ?? '').join('') ?? '';
    return JSON.parse(text) as unknown;
  }
}
