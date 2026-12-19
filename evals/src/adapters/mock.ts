import type { GoldCase } from '../types';
import type { ExtractionInput, ModelAdapter } from './types';

/**
 * Deterministic adapter for CI: no network, no keys.
 * For a case with a recorded output (evals/mock/<id>.json, or an override passed in),
 * it returns that output; otherwise it echoes the gold draft. The recorded outputs model
 * realistic but safe misses, so the metrics are exercised rather than trivially 100%.
 */
export class MockAdapter implements ModelAdapter {
  readonly network = false;
  readonly id: string;
  private readonly gold: ReadonlyMap<string, GoldCase>;
  private readonly recorded: ReadonlyMap<string, unknown>;

  constructor(
    cases: readonly GoldCase[],
    recorded: ReadonlyMap<string, unknown> = new Map(),
    id = 'mock',
  ) {
    this.id = id;
    this.gold = new Map(cases.map((c) => [c.id, c]));
    this.recorded = recorded;
  }

  extract(input: ExtractionInput): Promise<unknown> {
    if (this.recorded.has(input.caseId)) {
      return Promise.resolve(structuredClone(this.recorded.get(input.caseId)));
    }
    const gold = this.gold.get(input.caseId);
    if (!gold) return Promise.reject(new Error(`mock: unknown case ${input.caseId}`));
    return Promise.resolve(structuredClone(gold.expected));
  }
}
