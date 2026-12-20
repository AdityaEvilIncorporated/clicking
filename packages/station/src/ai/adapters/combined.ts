import type { RxDraft } from '@clinic-os/schemas';
import type { ExtractOptions, Extractor, ScribeProvider, Transcriber, Transcript } from '../types';

/** Two-stage provider: one service transcribes, another extracts (Azure ASR → Bedrock LLM). */
export class CombinedProvider implements ScribeProvider {
  readonly id: string;
  readonly network = true;

  constructor(
    private readonly transcriber: Transcriber,
    private readonly extractor: Extractor,
  ) {
    this.id = `${transcriber.id}+${extractor.id}`;
  }

  transcribe(audio: Uint8Array, mimeType: string): Promise<Transcript> {
    return this.transcriber.transcribe(audio, mimeType);
  }

  extract(transcript: Transcript, options?: ExtractOptions): Promise<RxDraft> {
    return this.extractor.extract(transcript, options);
  }
}
