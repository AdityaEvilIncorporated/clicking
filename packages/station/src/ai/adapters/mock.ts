import { RxDraftSchema, type RxDraft } from '@clinic-os/schemas';
import { checkAudio } from '../audio';
import { AiError } from '../errors';
import type { ExtractOptions, ScribeProvider, Transcript } from '../types';

/** Synthetic transcript returned by the mock (invented; no real patient). */
export const MOCK_TRANSCRIPT: Transcript = {
  text: [
    'DOCTOR: Fever kab se hai?',
    'PATIENT: Teen din se.',
    'DOCTOR: Dolo 650 dete hain, ek tablet din mein teen baar, paanch din.',
  ].join('\n'),
};

/** Draft matching MOCK_TRANSCRIPT: unspoken route/instructions stay null. */
export const MOCK_DRAFT: RxDraft = {
  chief_complaints: [{ text: 'Fever for 3 days', source_quote: 'Teen din se.', confidence: 0.9 }],
  diagnosis: [],
  investigations: [],
  advice: [],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: null,
  audio_quality: 'ok',
  medications: [
    {
      brand: 'Dolo 650',
      generic_salt: null,
      dose: '1 tablet',
      frequency: 'TDS',
      duration: { value: 5, unit: 'days' },
      route: null,
      instructions: null,
      source_quote: 'Dolo 650 dete hain, ek tablet din mein teen baar, paanch din.',
      confidence: 0.95,
    },
  ],
};

export interface MockConfig {
  transcript?: Transcript;
  draft?: RxDraft;
}

/** Deterministic, offline provider for CI and AI_MODE=mock. */
export class MockProvider implements ScribeProvider {
  readonly id = 'mock';
  readonly network = false;
  private readonly transcript: Transcript;
  private readonly draft: RxDraft;

  constructor(cfg: MockConfig = {}) {
    this.transcript = cfg.transcript ?? MOCK_TRANSCRIPT;
    this.draft = RxDraftSchema.parse(cfg.draft ?? MOCK_DRAFT);
  }

  transcribe(audio: Uint8Array, mimeType: string): Promise<Transcript> {
    checkAudio(audio, mimeType);
    return Promise.resolve({ ...this.transcript });
  }

  extract(transcript: Transcript, _options?: ExtractOptions): Promise<RxDraft> {
    if (transcript.text.trim() === '')
      return Promise.reject(new AiError('input', 'transcript is empty'));
    return Promise.resolve(structuredClone(this.draft));
  }

  extractFromAudio(audio: Uint8Array, mimeType: string): Promise<RxDraft> {
    checkAudio(audio, mimeType);
    return Promise.resolve(structuredClone(this.draft));
  }
}
