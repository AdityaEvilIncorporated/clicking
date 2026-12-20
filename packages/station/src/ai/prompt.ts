import type { ExtractOptions, Transcript } from './types';

/**
 * Extraction contract (docs/04 §3). The one system prompt every adapter and the evals share,
 * so models are compared fairly and production uses what was evaluated.
 */
export const SCRIBE_SYSTEM_PROMPT = `You are a clinical transcription extractor for an Indian OPD clinic, NOT a physician.
Return one JSON object that matches the given schema. Rules:
- Extract ONLY medicines the DOCTOR prescribes for future use. Medicines a patient or relative mentions go to prior_meds_mentioned_not_prescribed, never to medications, unless the doctor explicitly says to continue them.
- If dose, frequency, duration, route or instructions were not said aloud, set them to null. NEVER infer a standard dose from medical knowledge.
- generic_salt is always null (it is filled later from the drug master).
- brand: the doctor's formulary brand the doctor meant (fix obvious mishearings using the formulary); keep strength only if it is part of the brand name.
- Later doctor decisions replace earlier ones ("nahi, ... dete hain").
- Every source_quote is copied word-for-word from a single transcript line. Do not translate it.
- Never add a diagnosis, complaint or advice the doctor did not say. Ignore chit-chat.
- frequency is one of OD BD TDS QID HS SOS STAT Q4H Q6H Q8H Q12H ALT_DAY WEEKLY MONTHLY or a pattern like 1-0-1; duration is {"value":n,"unit":"days|weeks|months"} or "CONTINUE".
- confidence is a number 0..1 or null.`;

export const TRANSCRIBE_PROMPT = `Transcribe this OPD consultation audio verbatim (English, Hindi or Hinglish).
Do not translate, summarise or correct anything. Put each speaker turn on its own line,
prefixed with DOCTOR:, PATIENT:, RELATIVE: or ASSISTANT:. Output plain text only.`;

export function formularyLine(options?: ExtractOptions): string {
  const brands = options?.formulary ?? [];
  return `Doctor's formulary: ${brands.length > 0 ? brands.join(', ') : '(none)'}`;
}

export function buildExtractUserPrompt(transcript: Transcript, options?: ExtractOptions): string {
  return `${formularyLine(options)}\n\nTranscript:\n${transcript.text}`;
}

export const AUDIO_EXTRACT_PROMPT =
  'Listen to the attached OPD consultation audio and return the RxDraft JSON following the system rules.';
