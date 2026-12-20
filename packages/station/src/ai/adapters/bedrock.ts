import { z } from 'zod';
import type { RxDraft } from '@clinic-os/schemas';
import { parseDraftText } from '../draft';
import { AiError } from '../errors';
import { SCRIBE_SYSTEM_PROMPT, buildExtractUserPrompt } from '../prompt';
import { assertBedrockModel, assertBedrockRegion } from '../region';
import { signSigV4, type SigV4Credentials } from '../sigv4';
import type { ExtractOptions, Extractor, FetchLike, Transcript } from '../types';

export interface BedrockConfig {
  /** ap-south-1 or ap-south-2. */
  region: string;
  /** `in.anthropic.claude-*` India profile (or an in-region `anthropic.claude-*` id). */
  modelId: string;
  credentials: SigV4Credentials;
  fetch: FetchLike;
  /** For tests. */
  now?: () => Date;
}

const MessagesResponseSchema = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).min(1),
});

/** AWS Bedrock India, Anthropic Messages via InvokeModel, signed with Web Crypto (D-027). */
export class BedrockExtractor implements Extractor {
  readonly id: string;
  private readonly region: string;
  private readonly url: URL;
  private readonly cfg: BedrockConfig;

  constructor(cfg: BedrockConfig) {
    this.region = assertBedrockRegion(cfg.region);
    const model = assertBedrockModel(cfg.modelId);
    if (!cfg.credentials.accessKeyId || !cfg.credentials.secretAccessKey) {
      throw new AiError('config', 'AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY are not set');
    }
    this.id = `bedrock:${model}`;
    this.cfg = cfg;
    this.url = new URL(
      `https://bedrock-runtime.${this.region}.amazonaws.com/model/${encodeURIComponent(model)}/invoke`,
    );
  }

  async extract(transcript: Transcript, options?: ExtractOptions): Promise<RxDraft> {
    if (transcript.text.trim() === '') throw new AiError('input', 'transcript is empty');
    const body = JSON.stringify({
      anthropic_version: 'bedrock-2023-05-31',
      max_tokens: 4096,
      temperature: 0,
      system: `${SCRIBE_SYSTEM_PROMPT}\nReturn only the JSON object, no prose and no code fences.`,
      messages: [{ role: 'user', content: buildExtractUserPrompt(transcript, options) }],
    });
    const headers = await signSigV4({
      method: 'POST',
      url: this.url,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body,
      region: this.region,
      service: 'bedrock',
      credentials: this.cfg.credentials,
      contentSha256Header: true,
      ...(this.cfg.now ? { now: this.cfg.now() } : {}),
    });
    const res = await this.cfg.fetch(this.url.href, { method: 'POST', headers, body });
    if (!res.ok) throw new AiError('provider', `${this.id}: HTTP ${res.status}`);
    let payload: unknown;
    try {
      payload = await res.json();
    } catch {
      throw new AiError('provider', `${this.id}: response was not valid JSON`);
    }
    const parsed = MessagesResponseSchema.safeParse(payload);
    if (!parsed.success) throw new AiError('provider', `${this.id}: unexpected response shape`);
    const text = parsed.data.content
      .filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('');
    return parseDraftText(text, this.id);
  }
}
