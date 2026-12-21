import type { RxDraft } from '@clinic-os/schemas';
import { postProcess, type DrugMatcher } from '@clinic-os/scribe';
import type { AudioBakeoffAdapter, AudioExtractionInput, AudioExtractionResult } from './types';

export interface MockBakeoffOptions {
  id: 'mock-vertex' | 'mock-azure-bedrock';
  label: string;
  baseLatencyMs: number;
  expectedByCaseId: ReadonlyMap<string, RxDraft>;
  matcher?: DrugMatcher;
}

/**
 * Deterministic offline adapter for CI and harness dry-runs (zero network, zero keys).
 * Simulates realistic latency variance and token counts while replaying expected drafts
 * and evaluating deterministic `@clinic-os/scribe` safety alerts when a matcher is supplied.
 */
export class MockBakeoffAdapter implements AudioBakeoffAdapter {
  readonly id: 'mock-vertex' | 'mock-azure-bedrock';
  readonly label: string;
  readonly network = false;
  private readonly baseLatencyMs: number;
  private readonly expectedByCaseId: ReadonlyMap<string, RxDraft>;
  private readonly matcher: DrugMatcher | undefined;

  constructor(opts: MockBakeoffOptions) {
    this.id = opts.id;
    this.label = opts.label;
    this.baseLatencyMs = opts.baseLatencyMs;
    this.expectedByCaseId = opts.expectedByCaseId;
    this.matcher = opts.matcher;
  }

  async extractAudio(input: AudioExtractionInput): Promise<AudioExtractionResult> {
    const draft = this.expectedByCaseId.get(input.caseId);
    if (!draft) {
      throw new Error(`mock adapter missing fixture for ${input.caseId}`);
    }
    const hash = input.caseId.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
    const jitterMs = (hash % 7) * 140;
    const latencyMs = this.baseLatencyMs + jitterMs;

    let alerts: AudioExtractionResult['alerts'];
    if (this.matcher) {
      const transcript = draft.medications
        .map((m) => `DOCTOR: ${m.source_quote ?? m.brand ?? m.generic_salt ?? ''}`)
        .join('\n');
      const processed = await postProcess({
        draft,
        transcript,
        matcher: this.matcher,
        ...(input.patient ? { patient: input.patient } : {}),
        ...(input.rules ? { rules: input.rules } : {}),
        providerId: this.id,
      });
      alerts = processed.alerts;
    }

    return {
      rawDraft: draft,
      latencyMs,
      usage: {
        audioSeconds: input.durationSeconds,
        inputTextTokens: 480 + (hash % 120),
        outputTextTokens: 290 + (hash % 80),
      },
      ...(alerts ? { alerts } : {}),
    };
  }
}
