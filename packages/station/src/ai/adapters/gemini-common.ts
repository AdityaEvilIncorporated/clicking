import { z } from 'zod';
import { RxDraftSchema, type RxDraft } from '@clinic-os/schemas';
import { checkAudio, toBase64 } from '../audio';
import { parseDraftText } from '../draft';
import { AiError } from '../errors';
import {
  AUDIO_EXTRACT_PROMPT,
  SCRIBE_SYSTEM_PROMPT,
  TRANSCRIBE_PROMPT,
  buildExtractUserPrompt,
  formularyLine,
} from '../prompt';
import type { ExtractOptions, FetchLike, ModelUsage, ScribeProvider, Transcript } from '../types';

/*
 * Shared generateContent client for Vertex (asia-south1) and the Gemini dev endpoint.
 * Same request body on both, so dev runs match production behaviour.
 */

const responseJsonSchema = z.toJSONSchema(RxDraftSchema, { io: 'output', unrepresentable: 'any' });

const GenerateContentResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z.object({ parts: z.array(z.object({ text: z.string().optional() })) }),
      }),
    )
    .min(1),
});

const count = z.number().int().nonnegative();
const UsageResponseSchema = z.object({
  usageMetadata: z.object({
    promptTokenCount: count,
    candidatesTokenCount: count.default(0),
    thoughtsTokenCount: count.default(0),
  }),
});

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

export abstract class GenerateContentProvider implements ScribeProvider {
  readonly network = true;
  abstract readonly id: string;
  protected abstract readonly fetchImpl: FetchLike;
  protected abstract readonly onUsage: ((usage: ModelUsage) => void) | undefined;

  /** Endpoint URL and auth headers for one call. */
  protected abstract endpoint(): Promise<{ url: string; headers: Record<string, string> }>;

  private async generate(parts: Part[], json: boolean): Promise<string> {
    const { url, headers } = await this.endpoint();
    const body: Record<string, unknown> = {
      contents: [{ role: 'user', parts }],
      // No temperature: Gemini 3.x ignores it and Google says later models will refuse it (T-067).
      generationConfig: json
        ? { responseMimeType: 'application/json', responseJsonSchema }
        : { responseMimeType: 'text/plain' },
    };
    if (json) body.systemInstruction = { parts: [{ text: SCRIBE_SYSTEM_PROMPT }] };
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    // Status only: the body may echo the transcript (A1.3).
    if (!res.ok) throw new AiError('provider', `${this.id}: HTTP ${res.status}`);
    let payload: unknown;
    try {
      payload = await res.json();
    } catch {
      throw new AiError('provider', `${this.id}: response was not valid JSON`);
    }
    // Before the shape check: Google bills every 200 answer, including ones we can't use.
    const usage = UsageResponseSchema.safeParse(payload);
    if (usage.success) {
      const u = usage.data.usageMetadata;
      this.onUsage?.({
        inputTokens: u.promptTokenCount,
        outputTokens: u.candidatesTokenCount + u.thoughtsTokenCount,
      });
    }
    const parsed = GenerateContentResponseSchema.safeParse(payload);
    if (!parsed.success) throw new AiError('provider', `${this.id}: unexpected response shape`);
    return parsed.data.candidates[0]?.content.parts.map((p) => p.text ?? '').join('') ?? '';
  }

  async transcribe(audio: Uint8Array, mimeType: string): Promise<Transcript> {
    const mime = checkAudio(audio, mimeType);
    const text = await this.generate(
      [{ inlineData: { mimeType: mime, data: toBase64(audio) } }, { text: TRANSCRIBE_PROMPT }],
      false,
    );
    return { text: text.trim() };
  }

  async extract(transcript: Transcript, options?: ExtractOptions): Promise<RxDraft> {
    if (transcript.text.trim() === '') throw new AiError('input', 'transcript is empty');
    const text = await this.generate([{ text: buildExtractUserPrompt(transcript, options) }], true);
    return parseDraftText(text, this.id);
  }

  async extractFromAudio(
    audio: Uint8Array,
    mimeType: string,
    options?: ExtractOptions,
  ): Promise<RxDraft> {
    const mime = checkAudio(audio, mimeType);
    const text = await this.generate(
      [
        { inlineData: { mimeType: mime, data: toBase64(audio) } },
        { text: `${AUDIO_EXTRACT_PROMPT}\n${formularyLine(options)}` },
      ],
      true,
    );
    return parseDraftText(text, this.id);
  }
}
