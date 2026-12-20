import { z } from 'zod';
import { checkAudio } from '../audio';
import { AiError } from '../errors';
import { assertAzureEndpoint } from '../region';
import type { FetchLike, Transcriber, Transcript } from '../types';

export interface AzureTranscribeConfig {
  endpoint: string;
  /** AZURE_OPENAI_REGION; required for custom-subdomain endpoints (must be centralindia). */
  region: string | undefined;
  apiKey: string;
  /** Deployment of gpt-4o-transcribe. */
  deployment: string;
  apiVersion: string;
  fetch: FetchLike;
}

export const AZURE_DEFAULT_API_VERSION = '2025-03-01-preview';

const EXT: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
};

const TranscriptionSchema = z.object({ text: z.string() });

/** Azure OpenAI centralindia `gpt-4o-transcribe` (India-resident fallback ASR, D-027). */
export class AzureTranscriber implements Transcriber {
  readonly id: string;
  private readonly url: string;
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;

  constructor(cfg: AzureTranscribeConfig) {
    const origin = assertAzureEndpoint(cfg.endpoint, cfg.region);
    if (!cfg.apiKey) throw new AiError('config', 'AZURE_OPENAI_KEY is not set');
    if (!/^[A-Za-z0-9._-]+$/.test(cfg.deployment)) {
      throw new AiError('config', 'AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT is missing or malformed');
    }
    this.id = `azure:${cfg.deployment}`;
    this.apiKey = cfg.apiKey;
    this.fetchImpl = cfg.fetch;
    this.url =
      `${origin}/openai/deployments/${cfg.deployment}/audio/transcriptions` +
      `?api-version=${encodeURIComponent(cfg.apiVersion)}`;
  }

  async transcribe(audio: Uint8Array, mimeType: string): Promise<Transcript> {
    const mime = checkAudio(audio, mimeType);
    const form = new FormData();
    // Neutral file name: never a patient, case or encounter id.
    form.append(
      'file',
      new Blob([new Uint8Array(audio)], { type: mime }),
      `audio.${EXT[mime] ?? 'bin'}`,
    );
    form.append('response_format', 'json');
    const res = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: { 'api-key': this.apiKey },
      body: form,
    });
    if (!res.ok) throw new AiError('provider', `${this.id}: HTTP ${res.status}`);
    let payload: unknown;
    try {
      payload = await res.json();
    } catch {
      throw new AiError('provider', `${this.id}: response was not valid JSON`);
    }
    const parsed = TranscriptionSchema.safeParse(payload);
    if (!parsed.success) throw new AiError('provider', `${this.id}: unexpected response shape`);
    return { text: parsed.data.text.trim() };
  }
}
