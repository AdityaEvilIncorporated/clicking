import type { ExtractionInput } from './adapters/types';

/**
 * Extraction contract (docs/04 §3). One prompt for evals, bake-off and production: it lives in
 * the T-019 provider package so what ships is what was evaluated.
 */
export { SCRIBE_SYSTEM_PROMPT as SYSTEM_PROMPT } from '@clinic-os/station/ai';

export function buildUserPrompt(input: ExtractionInput): string {
  const lines = input.transcript.map((t) => `${t.speaker.toUpperCase()}: ${t.text}`).join('\n');
  return `Doctor's formulary: ${input.formulary.join(', ')}\n\nTranscript:\n${lines}`;
}
