import type { BakeoffCandidateId, TokenUsage } from './types';

/**
 * Transparent INR/consult cost estimation for T-012 bake-off comparisons.
 * All rates are USD list prices converted at INR_PER_USD (override via BAKEOFF_INR_PER_USD).
 */
export interface CandidatePricing {
  /** USD per minute of audio input (0 if billed via audio tokens). */
  audioPerMinuteUsd: number;
  /** Audio tokens billed per second of speech (Gemini multimodal = 32 tokens/sec). */
  audioTokensPerSecond: number;
  /** USD per 1M audio input tokens (when billed by token). */
  audioInputPer1MTokensUsd: number;
  /** USD per 1M text input tokens. */
  textInputPer1MTokensUsd: number;
  /** USD per 1M text output tokens. */
  textOutputPer1MTokensUsd: number;
}

export const DEFAULT_INR_PER_USD = 86;

export const CANDIDATE_PRICING: Record<BakeoffCandidateId, CandidatePricing> = {
  // Google AI Studio gemini-2.5-flash (D-031 synthetic-only dev tier; ₹0 on free tier, Flash list rates shown for projection)
  'gemini-dev': {
    audioPerMinuteUsd: 0,
    audioTokensPerSecond: 32,
    audioInputPer1MTokensUsd: 1.0,
    textInputPer1MTokensUsd: 0.3,
    textOutputPer1MTokensUsd: 2.5,
  },
  // Vertex AI asia-south1 gemini-2.5-flash multimodal generateContent (audio input $1.00/1M tok @ 32 tok/s, text in $0.30/1M, text out $2.50/1M)
  'vertex-audio': {
    audioPerMinuteUsd: 0,
    audioTokensPerSecond: 32,
    audioInputPer1MTokensUsd: 1.0,
    textInputPer1MTokensUsd: 0.3,
    textOutputPer1MTokensUsd: 2.5,
  },
  // Azure OpenAI centralindia gpt-4o-transcribe ($0.006/min) + AWS Bedrock India Claude Haiku (~$0.80/1M in, $4.00/1M out)
  'azure-asr-bedrock-llm': {
    audioPerMinuteUsd: 0.006,
    audioTokensPerSecond: 0,
    audioInputPer1MTokensUsd: 0,
    textInputPer1MTokensUsd: 0.8,
    textOutputPer1MTokensUsd: 4.0,
  },
  'mock-vertex': {
    audioPerMinuteUsd: 0,
    audioTokensPerSecond: 32,
    audioInputPer1MTokensUsd: 1.0,
    textInputPer1MTokensUsd: 0.3,
    textOutputPer1MTokensUsd: 2.5,
  },
  'mock-azure-bedrock': {
    audioPerMinuteUsd: 0.006,
    audioTokensPerSecond: 0,
    audioInputPer1MTokensUsd: 0,
    textInputPer1MTokensUsd: 0.8,
    textOutputPer1MTokensUsd: 4.0,
  },
};

export function estimateCostInr(
  usage: TokenUsage,
  pricing: CandidatePricing,
  inrPerUsd: number = DEFAULT_INR_PER_USD,
): number {
  const audioMinuteUsd = (usage.audioSeconds / 60) * pricing.audioPerMinuteUsd;
  const audioTokenUsd =
    ((usage.audioSeconds * pricing.audioTokensPerSecond) / 1_000_000) *
    pricing.audioInputPer1MTokensUsd;
  const textInUsd = (usage.inputTextTokens / 1_000_000) * pricing.textInputPer1MTokensUsd;
  const textOutUsd = (usage.outputTextTokens / 1_000_000) * pricing.textOutputPer1MTokensUsd;
  return (audioMinuteUsd + audioTokenUsd + textInUsd + textOutUsd) * inrPerUsd;
}
