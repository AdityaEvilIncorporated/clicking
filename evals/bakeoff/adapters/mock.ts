import type { RxDraft } from '@clinic-os/schemas';
import type { AudioBakeoffAdapter, AudioExtractionInput, AudioExtractionResult } from './types';

export interface MockBakeoffOptions {
  id: 'mock-vertex' | 'mock-azure-bedrock';
  label: string;
  baseLatencyMs: number;
  expectedByCaseId: ReadonlyMap<string, RxDraft>;
}

/**
 * Deterministic offline adapter for CI and harness dry-runs (zero network, zero keys).
 * Simulates realistic latency variance and token counts while replaying expected drafts.
 */
export class MockBakeoffAdapter implements AudioBakeoffAdapter {
  readonly id: 'mock-vertex' | 'mock-azure-bedrock';
  readonly label: string;
  readonly network = false;
  private readonly baseLatencyMs: number;
  private readonly expectedByCaseId: ReadonlyMap<string, RxDraft>;

  constructor(opts: MockBakeoffOptions) {
    this.id = opts.id;
    this.label = opts.label;
    this.baseLatencyMs = opts.baseLatencyMs;
    this.expectedByCaseId = opts.expectedByCaseId;
  }

  async extractAudio(input: AudioExtractionInput): Promise<AudioExtractionResult> {
    const draft = this.expectedByCaseId.get(input.caseId);
    if (!draft) {
      throw new Error(`mock adapter missing fixture for ${input.caseId}`);
    }
    const hash = input.caseId.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
    const jitterMs = (hash % 7) * 140;
    const latencyMs = this.baseLatencyMs + jitterMs;

    return {
      rawDraft: draft,
      latencyMs,
      usage: {
        audioSeconds: input.durationSeconds,
        inputTextTokens: 480 + (hash % 120),
        outputTextTokens: 290 + (hash % 80),
      },
    };
  }
}
