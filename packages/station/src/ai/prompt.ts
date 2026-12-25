import type { ExtractOptions, Transcript } from './types';

/**
 * Extraction contract (docs/04 §3). The one system prompt every adapter and the evals share,
 * so models are compared fairly and production uses what was evaluated.
 */
export const SCRIBE_SYSTEM_PROMPT = `You are a clinical transcription extractor for an Indian OPD clinic, NOT a physician.
Return one JSON object that matches the given schema. Rules:
- Extract ONLY medicines the DOCTOR prescribes for future use. Medicines a patient or relative mentions go to prior_meds_mentioned_not_prescribed, never to medications, unless the doctor explicitly says to continue them.
- If dose, frequency, duration, route or instructions were not said aloud, set them to null. NEVER infer a standard dose from medical knowledge.
- dose is the whole amount for one time, in English with figures: "do goli" is "2 tablets", "aadha chammach" is "0.5 spoon". Keep what it is mixed in and where it goes when the doctor said it ("2 drops in each eye", "1 scoop in 200 ml milk").
- generic_salt is always null (it is filled later from the drug master).
- brand: the doctor's formulary brand the doctor meant (fix obvious mishearings using the formulary); keep strength only if it is part of the brand name.
- Later doctor decisions replace earlier ones ("nahi, ... dete hain").
- Every source_quote is copied word-for-word from a single transcript line. Do not translate it.
- Never add a diagnosis, complaint or advice the doctor did not say. Ignore chit-chat.
- frequency is one of OD BD TDS QID HS SOS STAT Q4H Q6H Q8H Q12H ALT_DAY WEEKLY MONTHLY or a pattern like 1-0-1; duration is {"value":n,"unit":"days|weeks|months"} or "CONTINUE". Keep the unit that was said ("do hafte" is 2 weeks, not 14 days). HS only when bedtime or sleep is said; once "raat ko" is OD with instructions "at night".
- confidence is a number 0..1 or null.
- Speaker gate: a medication's source_quote must come from a DOCTOR: line. Code checks every quote against the transcript and every number against the quote, and deletes what was not said.

Examples (synthetic; medications only, other keys as usual):
1) Missing dose stays null.
DOCTOR: Metformin shuru karte hain, khane ke baad.
→ "medications":[{"brand":"Metformin","generic_salt":null,"dose":null,"frequency":null,"duration":null,"route":null,"instructions":"after food","source_quote":"Metformin shuru karte hain, khane ke baad","confidence":null}]
2) A patient's old medicine is not prescribed.
PATIENT: Kal raat Crocin liya tha.
DOCTOR: Dolo 650 ek goli din mein teen baar, teen din.
→ "medications":[{"brand":"Dolo 650","generic_salt":null,"dose":"1 tablet","frequency":"TDS","duration":{"value":3,"unit":"days"},"route":null,"instructions":null,"source_quote":"Dolo 650 ek goli din mein teen baar, teen din","confidence":null}], "prior_meds_mentioned_not_prescribed":[{"name":"Crocin","source_quote":"Kal raat Crocin liya tha"}]
3) The doctor changes their mind: only the final choice is prescribed.
DOCTOR: Azithral likh deta hoon... nahi, pehle Augmentin le chuke hain, Taxim-O 200 dete hain, din mein do baar, paanch din.
→ "medications":[{"brand":"Taxim-O 200","generic_salt":null,"dose":null,"frequency":"BD","duration":{"value":5,"unit":"days"},"route":null,"instructions":null,"source_quote":"Taxim-O 200 dete hain, din mein do baar, paanch din","confidence":null}]`;

export const TRANSCRIBE_PROMPT = `Transcribe this OPD consultation audio verbatim (English, Hindi or Hinglish).
Write every word in Roman letters, Hindi too ("din mein teen baar", never Devanagari), and medicine
names as they are spelled on the pack. Do not translate, summarise or correct anything. Put each speaker turn on its own line,
prefixed with DOCTOR:, PATIENT:, RELATIVE: or ASSISTANT:. Output plain text only.`;

export function formularyLine(options?: ExtractOptions): string {
  const brands = options?.formulary ?? [];
  return `Doctor's formulary: ${brands.length > 0 ? brands.join(', ') : '(none)'}`;
}

/** Spelling help for brand only. The quote stays as heard, because the checks compare the two. */
export function spellingLine(options?: ExtractOptions): string {
  const names = options?.spellings ?? [];
  if (names.length === 0) return '';
  return `
Common Indian brand names, spelled as on the pack: ${names.join(', ')}
Use this list only to spell brand. When the name you heard sounds like a name in the formulary or in this list, write brand in that spelling and keep the strength that was said ("azeetral 500" is "Azithral 500", "pan dee" is "Pan-D"). source_quote stays as you heard it. When no name sounds the same, write what you heard. Never add a medicine because it is in a list.`;
}

export function buildExtractUserPrompt(transcript: Transcript, options?: ExtractOptions): string {
  return `${formularyLine(options)}\n\nTranscript:\n${transcript.text}`;
}

/** One step, audio in and draft out: there is no transcript, so the quote carries all the evidence. */
export const AUDIO_EXTRACT_PROMPT = `Listen to the attached OPD consultation audio and return the RxDraft JSON following the system rules.
There is no transcript here, so these rules replace the ones about transcript lines:
- Decide from the meaning who is speaking. Only the doctor's orders go in medications.
- source_quote is the doctor's exact words from the audio, in Roman letters ("din mein teen baar", never Devanagari). Write it before the other fields. It holds the medicine's name as it was spoken and every word said about its amount, how often and how many days. When those were said in different sentences, join them with " ... ".
- Fill dose, frequency, duration and instructions only from the words in that source_quote. What is not in it is null. Never put a word or number in source_quote that you did not hear.
- brand is the name that was spoken, not a similar product. When you are not sure of the name, write it as it sounded.
- Listen to the end and list every medicine the doctor orders, also creams, gels, drops, sprays, ORS and medicines to take only when needed. "zarurat ho toh" is SOS.`;
