import {
  AiError,
  DEFAULT_GEMINI_MODEL_ID,
  assertVertexModel,
  createScribeProvider,
  parseAiEnv,
  type AiEnv,
  type FetchLike,
} from '@clinic-os/station/ai';
import { createEgressFetch, egressAllowHostsFromEnv } from '@clinic-os/station/egress';
import { z } from 'zod';
import type { Turn } from '../src/types';
import { concatPcm16WithGaps, decodePcm16 } from './noise';
import { DEFAULT_SPEAKER_VOICES, SAMPLE_RATE_HZ, type VoiceProfile } from './types';

/*
 * T-019-compliant Gemini TTS client for AI_MODE=dev_synthetic (GEMINI_DEV_SYNTHETIC_API_KEY).
 * Validates mode and credentials via parseAiEnv + createScribeProvider, and wraps outbound
 * HTTP with createEgressFetch so vertex_mumbai and mock modes never reach AI Studio.
 * Never logs transcript text or API keys (AGENTS A1.3).
 */

/** Replaces gemini-2.5-flash-preview-tts, which Google shut down on 2026-11-17 (T-067). */
export const DEFAULT_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
export const GEMINI_DEV_HOST = 'generativelanguage.googleapis.com';

const TtsResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z.object({
          parts: z.array(
            z.object({
              inlineData: z
                .object({
                  mimeType: z.string().optional(),
                  data: z.string().min(1),
                })
                .optional(),
            }),
          ),
        }),
      }),
    )
    .min(1),
});

export interface TtsSynthesizeOptions {
  env: AiEnv;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  rpm?: number;
  maxRetries?: number;
  model?: string;
}

export interface RateLimiter {
  waitTurn(): Promise<void>;
}

export function createRpmLimiter(
  rpm: number,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => number = () => Date.now(),
): RateLimiter {
  const intervalMs = rpm > 0 ? Math.ceil(60_000 / rpm) : 0;
  let nextAllowedAt = 0;
  return {
    async waitTurn(): Promise<void> {
      if (intervalMs <= 0) return;
      const t = now();
      if (t < nextAllowedAt) {
        await sleep(nextAllowedAt - t);
      }
      nextAllowedAt = Math.max(now(), nextAllowedAt) + intervalMs;
    },
  };
}

export class RateLimitExhaustedError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'RateLimitExhaustedError';
    this.status = status;
  }
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const sec = Number(headerVal.trim());
  if (Number.isFinite(sec) && sec >= 0) return Math.round(sec * 1000);
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) return Math.max(0, dateMs - Date.now());
  return null;
}

function decodeBase64(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

export function voicesForTranscript(turns: readonly Turn[]): Record<string, VoiceProfile> {
  const used: Record<string, VoiceProfile> = {};
  for (const t of turns) {
    if (!used[t.speaker]) {
      used[t.speaker] = DEFAULT_SPEAKER_VOICES[t.speaker];
    }
  }
  if (!used.doctor) used.doctor = DEFAULT_SPEAKER_VOICES.doctor;
  if (!used.patient) used.patient = DEFAULT_SPEAKER_VOICES.patient;
  return used;
}

/** One part per turn, each naming its speaker: the 3.8 speech models refuse a single script. */
export function buildMultiSpeakerTtsPayload(turns: readonly Turn[]): {
  parts: { text: string; speechMetadata: { speaker: 'Doctor' | 'Patient' } }[];
  doctorVoice: VoiceProfile;
  patientVoice: VoiceProfile;
} {
  return {
    parts: turns.map((t) => ({
      text: t.text,
      speechMetadata: {
        speaker: t.speaker === 'doctor' || t.speaker === 'assistant' ? 'Doctor' : 'Patient',
      },
    })),
    doctorVoice: DEFAULT_SPEAKER_VOICES.doctor,
    patientVoice: DEFAULT_SPEAKER_VOICES.patient,
  };
}

export class GeminiSyntheticTtsClient {
  private readonly model: string;
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private readonly limiter: RateLimiter;
  private readonly maxRetries: number;

  constructor(opts: TtsSynthesizeOptions) {
    const parsed = parseAiEnv(opts.env);
    if (parsed.mode !== 'dev_synthetic') {
      throw new AiError(
        parsed.mode === 'vertex_mumbai' ? 'residency' : 'config',
        `TTS synthesis requires AI_MODE=dev_synthetic (got ${parsed.mode})`,
      );
    }

    const model = assertVertexModel(
      (opts.model ?? (opts.env.GEMINI_TTS_MODEL_ID ?? '').trim()) || DEFAULT_TTS_MODEL,
    );

    // Gate credentials and residency through the T-019 provider factory.
    createScribeProvider(
      {
        ...opts.env,
        VERTEX_MODEL_ID: (opts.env.VERTEX_MODEL_ID ?? '').trim() || DEFAULT_GEMINI_MODEL_ID,
      },
      { provider: 'gemini_dev', ...(opts.fetch ? { fetch: opts.fetch } : {}) },
    );

    const apiKey = (opts.env.GEMINI_DEV_SYNTHETIC_API_KEY ?? '').trim();
    if (!apiKey) {
      throw new AiError('config', 'GEMINI_DEV_SYNTHETIC_API_KEY is not set');
    }

    this.model = model;
    this.apiKey = apiKey;
    this.fetchImpl = createEgressFetch(
      { mode: parsed.mode, allowHosts: egressAllowHostsFromEnv(opts.env) },
      opts.fetch,
    );
    this.sleepImpl = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.limiter = createRpmLimiter(opts.rpm ?? 8, this.sleepImpl);
    this.maxRetries = opts.maxRetries ?? 5;
  }

  get ttsModel(): string {
    return this.model;
  }

  private async callGenerateAudio(
    body: Record<string, unknown>,
    caseId: string,
  ): Promise<Int16Array> {
    const url = `https://${GEMINI_DEV_HOST}/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      await this.limiter.waitTurn();
      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify(body),
      });

      if (res.status === 429 || res.status === 503) {
        if (attempt === this.maxRetries) {
          throw new RateLimitExhaustedError(
            res.status,
            `TTS rate limit exhausted on ${caseId} (HTTP ${res.status})`,
          );
        }
        const retryMs =
          parseRetryAfterMs(res.headers.get('retry-after')) ??
          Math.min(60_000, 1500 * Math.pow(2, attempt));
        await this.sleepImpl(retryMs);
        continue;
      }

      if (!res.ok) {
        throw new AiError('provider', `gemini_tts:${this.model}: HTTP ${res.status} on ${caseId}`);
      }

      let rawJson: unknown;
      try {
        rawJson = await res.json();
      } catch {
        throw new AiError('provider', `gemini_tts:${this.model}: invalid JSON on ${caseId}`);
      }

      const parsed = TtsResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        throw new AiError(
          'provider',
          `gemini_tts:${this.model}: missing audio payload on ${caseId}`,
        );
      }
      const part = parsed.data.candidates[0]?.content.parts.find((p) => p.inlineData?.data);
      if (!part?.inlineData?.data) {
        throw new AiError(
          'provider',
          `gemini_tts:${this.model}: empty audio inlineData on ${caseId}`,
        );
      }
      return decodePcm16(decodeBase64(part.inlineData.data));
    }

    throw new RateLimitExhaustedError(429, `TTS retries exhausted on ${caseId}`);
  }

  /**
   * Synthesizes a multi-speaker consult using distinct male (`Charon`) and female (`Kore`)
   * voices, falling back to per-turn synthesis if multi-speaker output is unavailable.
   */
  async synthesizeConsult(
    caseId: string,
    turns: readonly Turn[],
  ): Promise<{ pcm: Int16Array; sampleRate: number }> {
    const distinctSpeakers = new Set(turns.map((t) => t.speaker));
    if (distinctSpeakers.size <= 2) {
      const { parts, doctorVoice, patientVoice } = buildMultiSpeakerTtsPayload(turns);
      const pcm = await this.callGenerateAudio(
        {
          contents: [{ role: 'user', parts }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              multiSpeakerVoiceConfig: {
                speakerVoiceConfigs: [
                  {
                    speaker: 'Doctor',
                    voiceConfig: { prebuiltVoiceConfig: { voiceName: doctorVoice.voiceName } },
                  },
                  {
                    speaker: 'Patient',
                    voiceConfig: { prebuiltVoiceConfig: { voiceName: patientVoice.voiceName } },
                  },
                ],
              },
            },
          },
        },
        caseId,
      );
      return { pcm, sampleRate: SAMPLE_RATE_HZ };
    }

    // >2 speaker roles (e.g. doctor + patient + relative/assistant): synthesize per turn with distinct voices
    const segments: Int16Array[] = [];
    for (const turn of turns) {
      const voice = DEFAULT_SPEAKER_VOICES[turn.speaker];
      const seg = await this.callGenerateAudio(
        {
          contents: [{ role: 'user', parts: [{ text: turn.text }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: voice.voiceName } },
            },
          },
        },
        caseId,
      );
      segments.push(seg);
    }
    return { pcm: concatPcm16WithGaps(segments, 260, SAMPLE_RATE_HZ), sampleRate: SAMPLE_RATE_HZ };
  }
}
