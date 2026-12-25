import { assertVertexLocation, assertVertexModel } from '../region';
import { AiError } from '../errors';
import type { FetchLike, ModelUsage } from '../types';
import { GenerateContentProvider, type Sleep } from './gemini-common';

export interface VertexConfig {
  projectId: string;
  /** Must be asia-south1. */
  location: string;
  /** From VERTEX_MODEL_ID (T-012 verifies the GA id; never hard-coded, L-008). */
  model: string;
  /** Returns an OAuth access token (service-account JWT exchange, or a gcloud token for manual runs). */
  getAccessToken: () => Promise<string>;
  fetch: FetchLike;
  onUsage?: ((usage: ModelUsage) => void) | undefined;
  sleep?: Sleep | undefined;
}

/** Vertex AI generateContent in Mumbai with inline audio (D-027). Never the Live endpoint. */
export class VertexProvider extends GenerateContentProvider {
  readonly id: string;
  protected readonly fetchImpl: FetchLike;
  protected readonly onUsage: ((usage: ModelUsage) => void) | undefined;
  private readonly url: string;
  private readonly getAccessToken: () => Promise<string>;

  constructor(cfg: VertexConfig) {
    super(cfg.sleep);
    const location = assertVertexLocation(cfg.location);
    const model = assertVertexModel(cfg.model);
    if (!/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(cfg.projectId)) {
      throw new AiError('config', 'GCP_PROJECT_ID is missing or malformed');
    }
    this.id = `vertex:${model}`;
    this.fetchImpl = cfg.fetch;
    this.onUsage = cfg.onUsage;
    this.getAccessToken = cfg.getAccessToken;
    this.url =
      `https://${location}-aiplatform.googleapis.com/v1/projects/${cfg.projectId}` +
      `/locations/${location}/publishers/google/models/${encodeURIComponent(model)}:generateContent`;
  }

  protected async endpoint(): Promise<{ url: string; headers: Record<string, string> }> {
    const token = await this.getAccessToken();
    if (!token) throw new AiError('config', 'vertex: no access token');
    return { url: this.url, headers: { authorization: `Bearer ${token}` } };
  }
}
