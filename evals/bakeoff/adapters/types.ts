import type { SafetyPatient, SafetyRules } from '@clinic-os/safety';
import type { EvalSafetyAlert } from '../../src/metrics';
import type { AudioMimeType, BakeoffCandidateId, TokenUsage } from '../types';

export interface AudioExtractionInput {
  caseId: string;
  audioBytes: Uint8Array;
  mimeType: AudioMimeType;
  durationSeconds: number;
  formulary: readonly string[];
  patient?: SafetyPatient;
  rules?: SafetyRules;
}

export interface AudioExtractionResult {
  rawDraft: unknown;
  latencyMs: number;
  usage: TokenUsage;
  alerts?: readonly EvalSafetyAlert[];
}

export interface AudioBakeoffAdapter {
  readonly id: BakeoffCandidateId;
  readonly label: string;
  readonly network: boolean;
  extractAudio(input: AudioExtractionInput): Promise<AudioExtractionResult>;
}
