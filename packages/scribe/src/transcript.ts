// Speaker-labelled transcripts (T-021). The transcriber is asked for one turn per line,
// prefixed DOCTOR:, PATIENT:, RELATIVE: or ASSISTANT: (station TRANSCRIBE_PROMPT).
import { tokenize } from './tokens';

export const SPEAKERS = ['doctor', 'patient', 'relative', 'assistant', 'unknown'] as const;
export type Speaker = (typeof SPEAKERS)[number];

export interface TranscriptLine {
  speaker: Speaker;
  text: string;
  tokens: string[];
}

const LABEL = /^\s*(doctor|dr|patient|relative|attendant|assistant|nurse)\s*[:\-–]\s*(.*)$/i;
const LABEL_MAP: Readonly<Record<string, Speaker>> = {
  doctor: 'doctor',
  dr: 'doctor',
  patient: 'patient',
  relative: 'relative',
  attendant: 'relative',
  assistant: 'assistant',
  nurse: 'assistant',
};

/**
 * Splits a transcript into turns. A line without a known label is `unknown`, never `doctor`:
 * the speaker gate only trusts lines the transcriber attributed to the doctor.
 */
export function parseTranscript(text: string): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === '') continue;
    const m = LABEL.exec(raw);
    const speaker = m ? (LABEL_MAP[(m[1] ?? '').toLowerCase()] ?? 'unknown') : 'unknown';
    const body = (m ? (m[2] ?? '') : raw).trim();
    if (body === '') continue;
    lines.push({ speaker, text: body, tokens: tokenize(body) });
  }
  return lines;
}

/**
 * The words the model says it heard for one medicine, when there is no transcript (one-step
 * reading). They count as the doctor's, because the model was asked for the doctor's orders only,
 * unless a label in them says otherwise.
 */
export function quoteLine(quote: string): TranscriptLine {
  const turns = parseTranscript(quote);
  const other = turns.find((t) => t.speaker !== 'doctor' && t.speaker !== 'unknown');
  return {
    speaker: other?.speaker ?? 'doctor',
    text: turns.map((t) => t.text).join(' '),
    tokens: turns.flatMap((t) => t.tokens),
  };
}

/** Renders turns ({speaker, text}) as the labelled text the transcriber produces. */
export function renderTranscript(
  turns: readonly { speaker: Exclude<Speaker, 'unknown'>; text: string }[],
): string {
  return turns.map((t) => `${t.speaker.toUpperCase()}: ${t.text}`).join('\n');
}
