// Paid Google for one or two consenting clinics (T-095, D-033). The rules are in the database
// (control 0031, patient 0031); this file joins them with the server's own settings and makes sure
// that every recording asks for permission, is written down, and is paid for within the limit.
import type { Tx } from '@clinic-os/db/client';
import type { DockAiProvider } from '@clinic-os/dock-sdk/server';
import type { GoogleRefusal, GoogleScribeState } from '@clinic-os/scribe/google';
import {
  beginGoogleScribeCall,
  getScribeMode,
  settleGoogleScribeCall,
  type GoogleScribeStatus,
} from '@clinic-os/scribe/db';
import {
  AiError,
  createGoogleClinicProvider,
  DEFAULT_INR_PER_USD,
  geminiPrice,
  readGoogleClinicConfig,
  type AiEnv,
  type FetchLike,
  type ModelUsage,
} from '@clinic-os/station/ai';

/** One clinic's voice switches, as every route and dock must see them. */
export interface ClinicScribeState {
  mode: 'ambient' | 'dictation_or_manual';
  testOnly: boolean;
  /** Voice works here without a passed voice test (D-068). The doctor is told. */
  untested: boolean;
  /** Set when the clinic is on paid Google. Its sound then goes there or nowhere. */
  google: GoogleScribeState | null;
}

/** The settings this path may read, by name, so that nothing else can come along. */
export const aiEnvOf = (env: object): AiEnv => {
  const all = env as Readonly<Record<string, unknown>>;
  return Object.fromEntries(
    [
      'APP_ENV',
      'GEMINI_DEV_SYNTHETIC_API_KEY',
      'GOOGLE_SCRIBE_PROJECT_ID',
      'GOOGLE_SCRIBE_SA_KEY_JSON',
      'GOOGLE_SCRIBE_MODEL_ID',
    ].flatMap((name) => (typeof all[name] === 'string' ? [[name, all[name]]] : [])),
  );
};

/** The database's answer, plus what only this server knows: is the account connected, which model? */
function withServerSettings(status: GoogleScribeStatus, env: AiEnv): GoogleScribeState {
  let refusal: GoogleRefusal | null = status.refusal;
  let startRefusal: GoogleRefusal | null = status.startRefusal;
  let own: GoogleRefusal | null = null;
  try {
    if (readGoogleClinicConfig(env).model !== status.modelId) own = 'google_test_missing';
  } catch {
    own = 'google_not_connected';
  }
  refusal ??= own;
  startRefusal ??= own;
  return { refusal, startRefusal };
}

export async function readClinicScribe(
  tx: Tx,
  clinicId: string,
  env: AiEnv,
): Promise<ClinicScribeState> {
  const info = await getScribeMode(tx, clinicId, { appEnv: env.APP_ENV });
  if (!info.google) {
    return { mode: info.mode, testOnly: info.testOnly, untested: false, google: null };
  }
  return {
    mode: 'ambient',
    testOnly: info.google.testOnly,
    untested: info.google.untested,
    google: withServerSettings(info.google, env),
  };
}

// ───────────── Cost ─────────────

/** Google adds 18% tax to the bill of an Indian account. */
const WITH_TAX = 1.18;
const AUDIO_TOKENS_PER_SECOND = 32;
/** Instructions, the doctor's medicine names and the answer's shape. */
const PROMPT_TOKENS = 6_000;
const ANSWER_TOKENS = 8_000;
/** The recorder writes about 24,000 bits a second. */
const BYTES_PER_SECOND = 3_000;
const MAX_PAISE = 1_000_000;

export function googleCostPaise(model: string, usage: ModelUsage): number {
  const price = geminiPrice(model);
  const usd =
    (usage.inputTokens * price.audioInput + usage.outputTokens * price.output) / 1_000_000;
  return Math.min(MAX_PAISE, Math.ceil(usd * WITH_TAX * DEFAULT_INR_PER_USD * 100));
}

export const estimateSeconds = (bytes: number): number =>
  Math.min(7_200, Math.max(1, Math.ceil(bytes / BYTES_PER_SECOND)));

/** Google is asked a second time when its first answer can't be read, so two answers. */
export function reservePaise(model: string, seconds: number): number {
  return googleCostPaise(model, {
    inputTokens: 2 * (seconds * AUDIO_TOKENS_PER_SECOND + PROMPT_TOKENS),
    outputTokens: 2 * ANSWER_TOKENS,
  });
}

// ───────────── Sending ─────────────

export interface ClinicGoogleOptions {
  env: AiEnv;
  /** One control-plane transaction as the signed-in doctor. */
  run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  fetch?: FetchLike;
  /** Tests only. */
  getAccessToken?: () => Promise<string>;
}

/**
 * The provider the voice docks get for a clinic on paid Google. It takes sound in one step only,
 * and Google receives the sound, the instructions and the doctor's medicine names: nothing that
 * says who the patient is or which clinic it is.
 */
export function clinicGoogleProvider(opts: ClinicGoogleOptions): DockAiProvider {
  const { model } = readGoogleClinicConfig(opts.env);
  const soundOnly = () =>
    Promise.reject(new AiError('config', 'paid Google reads sound in one step only'));
  return {
    id: `vertex:${model}`,
    network: true,
    transcribe: soundOnly,
    extract: soundOnly,
    async extractFromAudio(audio, mimeType, options) {
      const used = { inputTokens: 0, outputTokens: 0 };
      const provider = createGoogleClinicProvider(opts.env, {
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
        ...(opts.getAccessToken ? { getAccessToken: opts.getAccessToken } : {}),
        onUsage: (u) => {
          used.inputTokens += u.inputTokens;
          used.outputTokens += u.outputTokens;
        },
      });
      const seconds = estimateSeconds(audio.byteLength);
      const reserved = reservePaise(model, seconds);
      const started = await opts.run((tx) =>
        beginGoogleScribeCall(tx, { modelId: model, seconds, reservePaise: reserved }),
      );
      if ('refusal' in started) {
        throw new AiError('config', `paid Google refused: ${started.refusal}`);
      }
      const settle = (costPaise: number) =>
        // The reserved amount stays when this fails, so the limit is never counted too low.
        opts
          .run((tx) => settleGoogleScribeCall(tx, { callId: started.callId, costPaise }))
          .catch(() => undefined);
      const draft = await provider.extractFromAudio(audio, mimeType, options);
      if (used.inputTokens > 0) await settle(googleCostPaise(model, used));
      return draft;
    },
  };
}
