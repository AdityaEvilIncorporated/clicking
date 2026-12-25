import {
  createListMatcher,
  extractEncounter,
  type DrugMatcher,
  type MasterDrug,
} from '@clinic-os/scribe';
import {
  createGoogleClinicProvider,
  createScribeProvider,
  SCRIBE_SYSTEM_PROMPT,
  type CreateScribeProviderOptions,
  type ScribeProvider,
} from '@clinic-os/station/ai';
import { geminiCandidatePricing, type CandidatePricing } from '../pricing';
import type { AudioBakeoffAdapter, AudioExtractionInput, AudioExtractionResult } from './types';

/*
 * Live bake-off candidates (T-012 / T-032), built only through the T-019 provider factory:
 * AI_MODE, the region guards and the India-only egress allowlist apply exactly as in production,
 * and each clip runs the production scribe pipeline (@clinic-os/scribe: one step from sound →
 * quote check, speaker gate, number check, drug master match, safety checks).
 * Manual runs only, never in CI; synthetic/consented clips per D-004/D-008.
 */

export type LiveCandidateId =
  'gemini-dev' | 'vertex-audio' | 'google-paid' | 'azure-asr-bedrock-llm';

const PROVIDER_OF: Record<
  Exclude<LiveCandidateId, 'google-paid'>,
  'gemini_dev' | 'vertex' | 'azure_bedrock'
> = {
  'gemini-dev': 'gemini_dev',
  'vertex-audio': 'vertex',
  'azure-asr-bedrock-llm': 'azure_bedrock',
};

const LABEL_OF: Record<LiveCandidateId, string> = {
  'gemini-dev': 'AI Studio, synthetic',
  'vertex-audio': 'Vertex asia-south1',
  'google-paid': 'Paid Google, global (T-095)',
  'azure-asr-bedrock-llm': 'Azure centralindia ASR + Bedrock India LLM',
};

/** Tokens are not reported by the provider layer: estimate ~4 characters per token. */
const tokens = (chars: number): number => Math.ceil(chars / 4);

export class ProviderBakeoffAdapter implements AudioBakeoffAdapter {
  readonly id: LiveCandidateId;
  readonly label: string;
  readonly network: boolean;
  readonly pricing?: CandidatePricing;
  private readonly provider: ScribeProvider;
  private readonly matcher: DrugMatcher;

  constructor(
    id: LiveCandidateId,
    provider: ScribeProvider,
    formulary: readonly (string | MasterDrug)[],
  ) {
    this.id = id;
    // Google provider ids are `<provider>:<model>`: name and price the model that really ran.
    const model = id === 'azure-asr-bedrock-llm' ? null : (provider.id.split(':')[1] ?? null);
    this.label = model === null ? LABEL_OF[id] : `${LABEL_OF[id]} (${model})`;
    if (model !== null) this.pricing = geminiCandidatePricing(model);
    this.network = provider.network;
    this.provider = provider;
    this.matcher = createListMatcher(formulary);
  }

  async extractAudio(input: AudioExtractionInput): Promise<AudioExtractionResult> {
    const started = performance.now();
    const out = await extractEncounter({
      provider: this.provider,
      oneStep: true,
      source: { kind: 'audio', bytes: input.audioBytes, mimeType: input.mimeType },
      matcher: this.matcher,
      formulary: input.formulary,
      ...(input.patient ? { patient: input.patient } : {}),
      ...(input.rules ? { rules: input.rules } : {}),
    });
    const latencyMs = Math.round(performance.now() - started);
    return {
      rawDraft: out.rx,
      latencyMs,
      usage: {
        audioSeconds: input.durationSeconds,
        inputTextTokens: tokens(SCRIBE_SYSTEM_PROMPT.length + input.formulary.join(', ').length),
        outputTextTokens: tokens(JSON.stringify(out.rx).length),
      },
      alerts: out.alerts,
    };
  }
}

/** A live candidate from the environment (AI_MODE + provider env names, see .env.example). */
export function liveCandidate(
  id: LiveCandidateId,
  formulary: readonly (string | MasterDrug)[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  options: Omit<CreateScribeProviderOptions, 'provider'> = {},
): ProviderBakeoffAdapter {
  return new ProviderBakeoffAdapter(
    id,
    id === 'google-paid'
      ? createGoogleClinicProvider(env, options.fetch ? { fetch: options.fetch } : {})
      : createScribeProvider(env, { ...options, provider: PROVIDER_OF[id] }),
    formulary,
  );
}

/**
 * T-012 step 1: one tiny synthetic extraction through the factory proves the configured model id
 * answers in asia-south1 (the factory refuses any other location or a Live/native-audio id).
 */
export async function verifyVertex(
  env: Readonly<Record<string, string | undefined>> = process.env,
  options: Omit<CreateScribeProviderOptions, 'provider'> = {},
): Promise<{ ok: true; latencyMs: number }> {
  const provider = createScribeProvider(env, { ...options, provider: 'vertex' });
  const started = performance.now();
  await provider.extract({ text: 'DOCTOR: Synthetic connectivity check. No medicines today.' });
  return { ok: true, latencyMs: Math.round(performance.now() - started) };
}

/**
 * T-012 D-031 step 1: verifies AI Studio (`gemini_dev`) under
 * `AI_MODE=dev_synthetic` using synthetic-only text before Vertex GCP is provisioned.
 */
export async function verifyGeminiDev(
  env: Readonly<Record<string, string | undefined>> = process.env,
  options: Omit<CreateScribeProviderOptions, 'provider'> = {},
): Promise<{ ok: true; providerId: string; latencyMs: number }> {
  const provider = createScribeProvider(env, { ...options, provider: 'gemini_dev' });
  const started = performance.now();
  await provider.extract({ text: 'DOCTOR: Synthetic connectivity check. No medicines today.' });
  return { ok: true, providerId: provider.id, latencyMs: Math.round(performance.now() - started) };
}
