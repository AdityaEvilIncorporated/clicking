import type { RxDraft } from '@clinic-os/schemas';

/** Plain-text transcript. Speaker-labelled lines (`DOCTOR: …`) when the provider can label them. */
export interface Transcript {
  text: string;
}

export interface ExtractOptions {
  /** The doctor's formulary brand names, so misheard brands can be resolved. */
  formulary?: readonly string[];
  /** Common brand names as printed on the pack, for spelling only (audio step). */
  spellings?: readonly string[];
}

export interface Transcriber {
  readonly id: string;
  transcribe(audio: Uint8Array, mimeType: string): Promise<Transcript>;
}

export interface Extractor {
  readonly id: string;
  /** Returns a validated RxDraft: unspoken values null, generic_salt always null (drug master fills it). */
  extract(transcript: Transcript, options?: ExtractOptions): Promise<RxDraft>;
}

/** What the scribe pipeline (T-021) and the bake-off (T-012) call. */
export interface ScribeProvider extends Transcriber, Extractor {
  readonly id: string;
  /** True when the provider makes network calls. Such providers never run in CI. */
  readonly network: boolean;
  /** Single-pass audio → RxDraft, for providers that take audio directly (Vertex, Gemini dev). */
  extractFromAudio?(
    audio: Uint8Array,
    mimeType: string,
    options?: ExtractOptions,
  ): Promise<RxDraft>;
}

/** Tokens the provider billed for one call. Counts only, never content. */
export interface ModelUsage {
  inputTokens: number;
  /** Answer plus thinking tokens: Google bills both at the output price. */
  outputTokens: number;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export const PROVIDER_IDS = ['mock', 'gemini_dev', 'vertex', 'azure_bedrock'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
