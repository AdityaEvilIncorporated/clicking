import { z } from 'zod';
import { RxDraftSchema, type RxDraft } from '@clinic-os/schemas';
import { checkAudio, toBase64 } from '../audio';
import { DraftFormatError, parseDraftText } from '../draft';
import { AiError } from '../errors';
import {
  AUDIO_EXTRACT_PROMPT,
  SCRIBE_SYSTEM_PROMPT,
  TRANSCRIBE_PROMPT,
  buildExtractUserPrompt,
  formularyLine,
  spellingLine,
} from '../prompt';
import type { ExtractOptions, FetchLike, ModelUsage, ScribeProvider, Transcript } from '../types';

/*
 * Shared generateContent client for Vertex (asia-south1) and the Gemini dev endpoint.
 * Same request body on both, so dev runs match production behaviour.
 */

type JsonSchema = z.core.JSONSchema.JSONSchema;
const responseJsonSchema: JsonSchema = z.toJSONSchema(RxDraftSchema, {
  io: 'output',
  unrepresentable: 'any',
});

/** The model writes keys in schema order: from audio it writes the conversation, then each quote, then fills the row. */
function audioSchema(schema: JsonSchema): JsonSchema {
  const out = structuredClone(schema);
  const props = out.properties ?? {};
  out.properties = { conversation: { type: 'string' }, ...props };
  out.required = ['conversation', ...(out.required ?? []).filter((k) => k !== 'conversation')];
  const rows = out.properties.medications as JsonSchema | undefined;
  const row = rows?.items as JsonSchema | undefined;
  const { source_quote, ...rest } = row?.properties ?? {};
  if (!row || source_quote === undefined) throw new Error('RxDraft schema has no source_quote');
  row.properties = { source_quote, ...rest };
  return out;
}
const audioJsonSchema = audioSchema(responseJsonSchema);

const GenerateContentResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z.object({ parts: z.array(z.object({ text: z.string().optional() })) }),
        finishReason: z.string().optional(),
      }),
    )
    .min(1),
});

const PromptFeedbackSchema = z.object({
  promptFeedback: z
    .object({
      blockReason: z.string().min(1).optional(),
    })
    .optional(),
});

const count = z.number().int().nonnegative();
const UsageResponseSchema = z.object({
  usageMetadata: z.object({
    promptTokenCount: count,
    candidatesTokenCount: count.default(0),
    thoughtsTokenCount: count.default(0),
  }),
});

/** Waits between retries (tests make it instant). */
export type Sleep = (ms: number) => Promise<void>;

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

/**
 * One question to the model, retries included. The browser waits 180 s for Finish, which asks two
 * questions, and the audio must be gone within 5 minutes.
 */
export const CALL_LIMIT_MS = 80_000;
/** Google answers these when it is busy; the same question usually works a moment later. */
const RETRY_STATUS: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);
const RETRY_WAIT_MS = [1_000, 4_000] as const;

export abstract class GenerateContentProvider implements ScribeProvider {
  readonly network = true;
  abstract readonly id: string;
  protected abstract readonly fetchImpl: FetchLike;
  protected abstract readonly onUsage: ((usage: ModelUsage) => void) | undefined;

  constructor(private readonly sleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {}

  /** Endpoint URL and auth headers for one call. */
  protected abstract endpoint(): Promise<{ url: string; headers: Record<string, string> }>;

  /**
   * Sends the request, again after a short wait when Google is busy or the connection drops: the
   * recording is deleted after a failure, so one bad moment must not lose the visit.
   */
  private async send(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
      const wait = RETRY_WAIT_MS[attempt];
      let status = 0;
      try {
        const res = await this.fetchImpl(url, { ...init, signal });
        if (res.ok) return res;
        status = res.status;
        await res.body?.cancel();
      } catch (err) {
        if (err instanceof AiError) throw err; // the egress guard refused it
        if (signal.aborted) throw new AiError('provider', `${this.id}: no answer in time`);
      }
      // Status only: the body may echo the transcript (A1.3).
      const reason = status === 0 ? 'connection failed' : `HTTP ${status}`;
      if (wait === undefined || signal.aborted || (status !== 0 && !RETRY_STATUS.has(status))) {
        throw new AiError('provider', `${this.id}: ${reason}`);
      }
      await this.sleep(wait);
    }
  }

  private inlineSystemPrompt(parts: Part[]): Part[] {
    const idx = parts.findIndex((p) => 'text' in p);
    if (idx === -1) return [{ text: SCRIBE_SYSTEM_PROMPT }, ...parts];
    return parts.map((p, i) =>
      i === idx && 'text' in p ? { text: `${SCRIBE_SYSTEM_PROMPT}\n\n${p.text}` } : p,
    );
  }

  private async generate(
    parts: Part[],
    schema: JsonSchema | null,
    signal: AbortSignal,
    inlineSystem = false,
  ): Promise<string> {
    const { url, headers } = await this.endpoint();
    const requestParts = schema && inlineSystem ? this.inlineSystemPrompt(parts) : parts;
    const body: Record<string, unknown> = {
      contents: [{ role: 'user', parts: requestParts }],
      // No temperature: Gemini 3.x ignores it and Google says later models will refuse it (T-067).
      // thinkingLevel LOW disables uncapped thinking tokens on Gemini 3.x Flash (~45% cheaper, T-125).
      generationConfig: schema
        ? {
            responseMimeType: 'application/json',
            responseJsonSchema: schema,
            thinkingConfig: { thinkingLevel: 'LOW' },
          }
        : { responseMimeType: 'text/plain' },
    };
    if (schema && !inlineSystem)
      body.systemInstruction = { parts: [{ text: SCRIBE_SYSTEM_PROMPT }] };
    const res = await this.send(
      url,
      {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      signal,
    );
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
    if (!parsed.success) {
      // Vertex can spuriously return promptFeedback.blockReason (e.g. PROHIBITED_CONTENT) when
      // SCRIBE_SYSTEM_PROMPT sits in systemInstruction with clinical audio; retry once in user part.
      const blocked = PromptFeedbackSchema.safeParse(payload);
      if (schema && !inlineSystem && blocked.success && blocked.data.promptFeedback?.blockReason) {
        return this.generate(parts, schema, signal, true);
      }
      throw new AiError('provider', `${this.id}: unexpected response shape`);
    }
    const answer = parsed.data.candidates[0];
    // Anything but STOP is an answer cut short: medicines said later would be missing without a word.
    if (answer?.finishReason !== undefined && answer.finishReason !== 'STOP') {
      throw new AiError('provider', `${this.id}: answer was cut short`);
    }
    return answer?.content.parts.map((p) => p.text ?? '').join('') ?? '';
  }

  /** A draft, asked for once more when the answer does not fit the schema. */
  private async draft(
    parts: Part[],
    schema = responseJsonSchema,
    stripConversation = false,
  ): Promise<RxDraft> {
    const signal = AbortSignal.timeout(CALL_LIMIT_MS);
    const parseOpts = stripConversation ? { stripConversation: true } : undefined;
    try {
      return parseDraftText(await this.generate(parts, schema, signal), this.id, parseOpts);
    } catch (err) {
      if (!(err instanceof DraftFormatError) || signal.aborted) throw err;
      return parseDraftText(await this.generate(parts, schema, signal), this.id, parseOpts);
    }
  }

  async transcribe(audio: Uint8Array, mimeType: string): Promise<Transcript> {
    const mime = checkAudio(audio, mimeType);
    const text = await this.generate(
      [{ inlineData: { mimeType: mime, data: toBase64(audio) } }, { text: TRANSCRIBE_PROMPT }],
      null,
      AbortSignal.timeout(CALL_LIMIT_MS),
    );
    return { text: text.trim() };
  }

  async extract(transcript: Transcript, options?: ExtractOptions): Promise<RxDraft> {
    if (transcript.text.trim() === '') throw new AiError('input', 'transcript is empty');
    return this.draft([{ text: buildExtractUserPrompt(transcript, options) }]);
  }

  async extractFromAudio(
    audio: Uint8Array,
    mimeType: string,
    options?: ExtractOptions,
  ): Promise<RxDraft> {
    const mime = checkAudio(audio, mimeType);
    return this.draft(
      [
        { inlineData: { mimeType: mime, data: toBase64(audio) } },
        { text: `${AUDIO_EXTRACT_PROMPT}\n${formularyLine(options)}${spellingLine(options)}` },
      ],
      audioJsonSchema,
      true,
    );
  }
}
