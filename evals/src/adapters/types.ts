import type { Turn } from '../types';

/** What every scribe model receives for one consultation (synthetic only, D-004). */
export interface ExtractionInput {
  caseId: string;
  transcript: readonly Turn[];
  /** The doctor's formulary (brand names), so misheard brands can be resolved. */
  formulary: readonly string[];
}

/**
 * A scribe model under evaluation. `extract` returns the model's raw JSON; the harness
 * validates it against RxDraftSchema, so adapters do not need to.
 */
export interface ModelAdapter {
  readonly id: string;
  /** True when extract() calls a remote API. Such adapters never run in CI. */
  readonly network: boolean;
  extract(input: ExtractionInput): Promise<unknown>;
}
