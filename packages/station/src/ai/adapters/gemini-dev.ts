import { assertVertexModel } from '../region';
import { AiError } from '../errors';
import type { FetchLike, ModelUsage } from '../types';
import { GenerateContentProvider, type Sleep } from './gemini-common';

export const GEMINI_DEV_HOST = 'generativelanguage.googleapis.com';

export interface GeminiDevConfig {
  apiKey: string;
  model: string;
  fetch: FetchLike;
  onUsage?: ((usage: ModelUsage) => void) | undefined;
  sleep?: Sleep | undefined;
}

/**
 * Gemini API (AI Studio) for AI_MODE=dev_synthetic only: synthetic audio, never real data
 * (D-008, D-027). The factory refuses it in any other mode. The key goes in a header, not
 * the URL, so it can't land in request logs.
 */
export class GeminiDevProvider extends GenerateContentProvider {
  readonly id: string;
  protected readonly fetchImpl: FetchLike;
  protected readonly onUsage: ((usage: ModelUsage) => void) | undefined;
  private readonly url: string;
  private readonly apiKey: string;

  constructor(cfg: GeminiDevConfig) {
    super(cfg.sleep);
    if (!cfg.apiKey) throw new AiError('config', 'GEMINI_DEV_SYNTHETIC_API_KEY is not set');
    const model = assertVertexModel(cfg.model);
    this.id = `gemini_dev:${model}`;
    this.apiKey = cfg.apiKey;
    this.fetchImpl = cfg.fetch;
    this.onUsage = cfg.onUsage;
    this.url = `https://${GEMINI_DEV_HOST}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  }

  protected endpoint(): Promise<{ url: string; headers: Record<string, string> }> {
    return Promise.resolve({ url: this.url, headers: { 'x-goog-api-key': this.apiKey } });
  }
}
