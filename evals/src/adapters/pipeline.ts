import { RxDraftSchema } from '@clinic-os/schemas';
import {
  createListMatcher,
  extractEncounter,
  renderTranscript,
  type DrugMatcher,
} from '@clinic-os/scribe';
import {
  createScribeProvider,
  type CreateScribeProviderOptions,
  type ProviderId,
  type ScribeProvider,
} from '@clinic-os/station/ai';
import type { GoldCase } from '../types';
import type { ExtractionInput, ModelAdapter } from './types';

/*
 * The production scribe pipeline as an eval adapter (T-021): transcript → provider from
 * createScribeProvider (T-019, AI_MODE) → @clinic-os/scribe extractEncounter (grounding, speaker
 * gate, number check, drug match, safety) → the RxDraft that would be saved. What is scored is
 * what ships. The drug master here is the synthetic formulary (no salts), so generic_salt stays
 * null and the D-007 contract check keeps its meaning.
 */
export class PipelineAdapter implements ModelAdapter {
  readonly id: string;
  readonly network: boolean;
  private readonly providerFor: (caseId: string) => ScribeProvider;
  private readonly matcher: DrugMatcher;

  constructor(opts: {
    id: string;
    network: boolean;
    providerFor: (caseId: string) => ScribeProvider;
    formulary: readonly string[];
  }) {
    this.id = opts.id;
    this.network = opts.network;
    this.providerFor = opts.providerFor;
    this.matcher = createListMatcher(opts.formulary);
  }

  async extract(input: ExtractionInput): Promise<unknown> {
    const out = await extractEncounter({
      provider: this.providerFor(input.caseId),
      source: { kind: 'transcript', transcript: { text: renderTranscript(input.transcript) } },
      matcher: this.matcher,
      formulary: input.formulary,
    });
    return out.rx;
  }
}

/**
 * CI: the mock provider (AI_MODE=mock), replaying a recorded raw model output per case
 * (evals/mock/<id>.json, or an override), else the gold draft. No network, no keys.
 */
export function mockPipelineAdapter(
  cases: readonly GoldCase[],
  formulary: readonly string[],
  recorded: ReadonlyMap<string, unknown> = new Map(),
  id = 'pipeline:mock',
): PipelineAdapter {
  const gold = new Map(cases.map((c) => [c.id, c]));
  return new PipelineAdapter({
    id,
    network: false,
    formulary,
    providerFor: (caseId) => {
      const raw = recorded.has(caseId) ? recorded.get(caseId) : gold.get(caseId)?.expected;
      if (raw === undefined) throw new Error(`mock: unknown case ${caseId}`);
      return createScribeProvider(
        { AI_MODE: 'mock' },
        { mock: { draft: RxDraftSchema.parse(raw) } },
      );
    },
  });
}

/**
 * Live runs (manual, never in CI): `pnpm evals --adapter gemini_dev` (or vertex, azure_bedrock). The env
 * (AI_MODE, GCP_PROJECT_ID, VERTEX_MODEL_ID, GCP_SA_KEY_JSON or GCP_ACCESS_TOKEN …) decides what
 * the factory allows; synthetic cases only (D-004, D-008).
 */
export function livePipelineAdapter(
  provider: Exclude<ProviderId, 'mock'>,
  formulary: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  options: Omit<CreateScribeProviderOptions, 'provider'> = {},
): PipelineAdapter {
  const p = createScribeProvider(env, { ...options, provider });
  return new PipelineAdapter({
    id: `pipeline:${provider}`,
    network: p.network,
    formulary,
    providerFor: () => p,
  });
}
