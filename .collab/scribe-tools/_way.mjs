// Experiment, no app code: changes the scribe's question before it is sent. WAY=words: the answer starts
// with the whole conversation. WAY=notes: only the clearer rules for the notes. WAY=two: a transcript first,
// then the question with the transcript and the sound. Load after _cache.mjs.
import { appendFileSync } from 'node:fs';
const WAY = process.env.WAY, next = globalThis.fetch;
const NOTES = `
Rules for the notes, all in English with Roman letters:
- chief_complaints: every trouble the patient has now, one item each, with since when if it was said.
- diagnosis: the illness as the doctor named it ("X lag raha hai", "X ho gaya hai", "yeh X hai"), also a plain one such as muscle spasm or viral cold. Nothing when the doctor did not name one: never conclude it from a report, a number or a symptom.
- investigations: only tests the doctor asks for now or for the next visit. A test that is already done is not one.
- advice: one item for each thing the doctor tells the patient to do, eat, avoid or stop, and each warning sign with "come back at once if". Not what the patient asks or suggests. source_quote is the doctor's own sentence.
- Never put a medicine, cream, gel, drops or ORS with its use in advice: it goes in medications, also when the doctor adds it in passing ("... bhi laga lena").
- A medicine the patient already takes and simply goes on with ("chal hi rahi hai", "chalu rakhiye") is in prior_meds_mentioned_not_prescribed, not in medications.
- A trouble the doctor only asks about, or the patient denies, is not a complaint.`;
const WORDS = `
Before anything else write conversation: every sentence of the audio in order, word for word in Roman letters, one line per speaker turn, starting with "D:" for the doctor or "P:" for anyone else. Do not shorten it. Spell a medicine as in the doctor's formulary when it sounds like a name there. Then fill the other fields from it; each source_quote is copied from a "D:" line (from a "P:" line for complaints and earlier medicines).`;
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.includes('generativelanguage')) return next(input, init);
  const body = JSON.parse(init?.body ?? (await input.clone().text()));
  const headers = init?.headers ?? input.headers;
  const send = (b) => next(url, { method: 'POST', headers, body: JSON.stringify(b) });
  const parts = body.contents[0].parts, q = parts.at(-1), schema = body.generationConfig.responseJsonSchema;
  q.text += NOTES;
  if (WAY === 'words') {
    q.text += WORDS;
    schema.properties = { conversation: { type: 'string' }, ...schema.properties };
    schema.required = ['conversation', ...(schema.required ?? [])];
  }
  if (WAY === 'two') {
    const t = await send({ contents: [{ role: 'user', parts: [parts[0], { text: 'Write down this clinic visit word for word, every sentence in order, in Roman letters (Hindi too, never Devanagari). One line per speaker turn, starting with "D:" for the doctor or "P:" for anyone else. Medicine names as on the pack. Do not shorten, translate or correct. Plain text only.' + (q.text.match(/\nDoctor's formulary: .*/)?.[0] ?? '') }] }], generationConfig: { responseMimeType: 'text/plain' } });
    if (!t.ok) return t;
    const words = (await t.json()).candidates[0].content.parts.map((p) => p.text ?? '').join('');
    q.text += `\nA first listener wrote down the conversation below. It can have mistakes: check it against the audio.\n${words}`;
  }
  const res = await send(body);
  if (!res.ok) return res;
  const j = await res.json(), u = j.usageMetadata;
  if (process.env.USAGE) appendFileSync(process.env.USAGE, JSON.stringify(u) + '\n');
  if (WAY === 'words') for (const p of j.candidates?.[0]?.content?.parts ?? []) {
    if (!p.text) continue;
    try { const d = JSON.parse(p.text); if (process.env.USAGE) appendFileSync(process.env.USAGE + '.words', JSON.stringify(d.conversation) + '\n'); delete d.conversation; p.text = JSON.stringify(d); } catch { /* cut short: let the app say so */ }
  }
  return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
};
