// AI provider layer (T-019, D-027). Import from '@clinic-os/station/ai'. Runs on Workers and Node
// (fetch + Web Crypto only, no vendor SDKs). Get providers only through createScribeProvider.
export { AiError, type AiErrorCode } from './errors';
export {
  AI_MODES,
  AiModeSchema,
  GOOGLE_CLINIC_MODE,
  parseAiEnv,
  type AiEnv,
  type AiMode,
  type AiStartupConfig,
  type GoogleClinicMode,
} from './mode';
export { createScribeProvider, type CreateScribeProviderOptions } from './factory';
export {
  createGoogleClinicProvider,
  readGoogleClinicConfig,
  type GoogleClinicConfig,
  type GoogleClinicOptions,
} from './google-clinic';
export { DEFAULT_INR_PER_USD, geminiListPrice, geminiPrice, type GeminiPrice } from './pricing';
export {
  PROVIDER_IDS,
  type ExtractOptions,
  type Extractor,
  type FetchLike,
  type ModelUsage,
  type ProviderId,
  type ScribeProvider,
  type Transcriber,
  type Transcript,
} from './types';
export { DEFAULT_GEMINI_MODEL_ID } from './models';
export {
  AUDIO_EXTRACT_PROMPT,
  SCRIBE_SYSTEM_PROMPT,
  TRANSCRIBE_PROMPT,
  buildExtractUserPrompt,
  spellingLine,
} from './prompt';
export { parseDraftText } from './draft';
export { SUPPORTED_AUDIO_MIME_TYPES, MAX_INLINE_AUDIO_BYTES } from './audio';
export {
  AZURE_INDIA_REGION,
  BEDROCK_INDIA_REGIONS,
  VERTEX_LOCATION,
  assertAzureEndpoint,
  assertBedrockModel,
  assertBedrockRegion,
  assertVertexLocation,
  assertVertexModel,
} from './region';
export { MOCK_DRAFT, MOCK_TRANSCRIPT, MockProvider } from './adapters/mock';
export { VertexProvider } from './adapters/vertex';
export { GeminiDevProvider } from './adapters/gemini-dev';
export { AzureTranscriber } from './adapters/azure';
export { BedrockExtractor } from './adapters/bedrock';
export { CombinedProvider } from './adapters/combined';
export { signSigV4 } from './sigv4';
