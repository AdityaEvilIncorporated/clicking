import type { RxDraft } from '@clinic-os/schemas';
import { extractEncounter, NO_PATIENT, type ScribeDraft } from '@clinic-os/scribe';
import {
  AiError,
  createScribeProvider,
  parseAiEnv,
  type AiEnv,
  type ScribeProvider,
} from '@clinic-os/station/ai';
import { IntegrationModeError } from '@clinic-os/station/integrations';
import type { ScribeRepo } from './repo';

/*
 * Extraction seam for ambient-scribe (T-020 / T-034): capture hands over the trimmed audio of
 * one consult; extraction runs @clinic-os/scribe's extractEncounter (transcribe -> extract ->
 * deterministic grounding/drug match/safety checks) and persists ai_draft_rx when version 1 does
 * not exist yet. Raw audio buffers are always zeroed in finally, and errors never leak PII.
 */

export interface ScribeAudioChunk {
  /** Chunk sequence number from the browser (gaps = silence trimmed by VAD). */
  seq: number;
  /** One standalone WebM/Opus file, ~10 s. */
  bytes: Uint8Array;
  mimeType: string;
}

export interface ScribeExtractionInput {
  clinicId: string;
  encounterId: string;
  sessionId: string;
  /** In seq order. */
  chunks: readonly ScribeAudioChunk[];
}

export interface ScribeExtractor {
  readonly id: string;
  extract(input: ScribeExtractionInput): Promise<ScribeDraft | RxDraft>;
}

/** Extraction can't run here (mode or provider not available). The consult falls back to manual. */
export class ExtractionUnavailableError extends Error {
  override name = 'ExtractionUnavailableError';
}

export const CHUNK_MIME_TYPE = 'audio/webm';

function concat(chunks: readonly ScribeAudioChunk[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.bytes.byteLength, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c.bytes, at);
    at += c.bytes.byteLength;
  }
  return out;
}

function isUnavailableError(err: unknown): boolean {
  if (err instanceof ExtractionUnavailableError) return true;
  if (err instanceof IntegrationModeError) return true;
  if (
    err instanceof AiError &&
    (err.code === 'config' || err.code === 'residency' || err.code === 'egress')
  ) {
    return true;
  }
  return false;
}

/**
 * Real @clinic-os/scribe extractor (T-034): resolves the Station/env ScribeProvider, loads clinic
 * patient/formulary context, runs extractEncounter with DB drug matcher + safety rules, persists
 * ai_draft_rx if version 1 is absent, and zeroes all audio buffers in finally.
 */
export function createScribeExtractor(opts: {
  resolveProvider: () => Promise<ScribeProvider> | ScribeProvider;
  repo: ScribeRepo;
}): ScribeExtractor {
  return {
    id: 'scribe',
    async extract(input) {
      if (input.chunks.length === 0) {
        throw new ExtractionUnavailableError('no speech captured');
      }
      const audio = concat(input.chunks);
      let failure: 'unavailable' | 'failed' | null = null;
      let draft: ScribeDraft | null = null;
      try {
        const provider = await opts.resolveProvider();
        const ctx = await opts.repo.getEncounterContext(input.encounterId);
        const doctorId = ctx?.doctorId ?? null;
        const patient = ctx?.patient ?? NO_PATIENT;
        const formulary = ctx?.formulary ?? [];

        draft = await opts.repo.withExtractionDeps(doctorId, ({ matcher, rules }) =>
          extractEncounter({
            provider,
            source: { kind: 'audio', bytes: audio, mimeType: CHUNK_MIME_TYPE },
            matcher,
            ...(formulary.length > 0 ? { formulary } : {}),
            patient,
            rules,
          }),
        );

        await opts.repo.saveDraftIfMissing(input.encounterId, draft);
      } catch (err) {
        // Never log or attach raw provider/parse errors as cause: they can quote transcript or PII (L-039).
        failure = isUnavailableError(err) ? 'unavailable' : 'failed';
      } finally {
        audio.fill(0);
        for (const c of input.chunks) {
          c.bytes.fill(0);
        }
      }
      if (failure === 'unavailable') {
        throw new ExtractionUnavailableError('extraction_unavailable');
      }
      if (failure === 'failed' || !draft) {
        throw new Error('extraction_failed');
      }
      return draft;
    },
  };
}

/**
 * Legacy mock-only stub kept for unit tests that assert RxDraft or pre-T-034 stub refusal.
 * Production routes use `createScribeExtractor` via `defaultDeps.extractor`.
 */
export function createStubExtractor(env: AiEnv = {}): ScribeExtractor {
  return {
    id: 'stub-mock',
    async extract(input) {
      const { mode } = parseAiEnv(env);
      if (mode === 'vertex_mumbai') {
        throw new ExtractionUnavailableError('extraction (T-021) is not wired in yet');
      }
      if (input.chunks.length === 0) throw new ExtractionUnavailableError('no speech captured');
      const provider = createScribeProvider({ AI_MODE: 'mock' });
      const audio = concat(input.chunks);
      try {
        if (provider.extractFromAudio)
          return await provider.extractFromAudio(audio, CHUNK_MIME_TYPE);
        return await provider.extract(await provider.transcribe(audio, CHUNK_MIME_TYPE));
      } finally {
        audio.fill(0);
        for (const c of input.chunks) c.bytes.fill(0);
      }
    },
  };
}
