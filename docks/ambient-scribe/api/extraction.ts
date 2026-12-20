import type { RxDraft } from '@clinic-os/schemas';
import { createScribeProvider, parseAiEnv, type AiEnv } from '@clinic-os/station/ai';

/*
 * The seam between capture (T-020, this dock) and extraction (T-021, packages/scribe). Capture
 * hands over the trimmed audio of one consult; extraction returns the RxDraft (nulls for anything
 * unspoken, AGENTS A1.3). T-021 supplies the real implementation; until it lands the stub below
 * returns the mock adapter's synthetic draft. The audio is wiped right after extract() settles,
 * whatever the outcome, so implementations must not keep references to the bytes.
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
  extract(input: ScribeExtractionInput): Promise<RxDraft>;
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

/**
 * Placeholder until T-021: the mock provider's synthetic draft, in AI_MODE mock or dev_synthetic.
 * Under vertex_mumbai it refuses (ExtractionUnavailableError) instead of serving a fake draft or
 * sending audio to a model without T-021's grounding and safety layer.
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
      if (provider.extractFromAudio) return provider.extractFromAudio(audio, CHUNK_MIME_TYPE);
      return provider.extract(await provider.transcribe(audio, CHUNK_MIME_TYPE));
    },
  };
}
