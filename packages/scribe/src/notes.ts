// The notes around the medicines: diagnosis, advice, tests. Pure TypeScript, no LLM (AGENTS Part A:
// the AI never proposes a diagnosis). A live model wrote "Hypothyroidism" where the doctor only read
// out a TSH value, and "use warm mustard oil" where the patient asked and the doctor said no. What
// can't be shown to be the doctor's is left out, and the doctor types it.
import { trigramSimilarity } from './matcher';
import { canonicalText, tokenize } from './tokens';

/** From this likeness on, another spelling is the same word ("dengu", "gastroentritis"). */
const SAME_WORD = 0.5;

const JOINING = /^(and|or|of|the|a|an|in|with|due|to|aur|ya|ka|ki|ke|mein|se)$/;

/** Plain words a doctor says in Hindi and the model writes in English. Never a disease name. */
const SAID_IN_HINDI: Readonly<Record<string, RegExp>> = {
  cold: /^(zukh?am|jukh?am|sardi)$/,
  cough: /^kh?aa?n?si$/,
  fever: /^bukh?aa?r$/,
  pain: /^dard$/,
  swelling: /^soo?jan$/,
  stomach: /^pet$/,
  throat: /^gal[ae]$/,
  ear: /^kaan$/,
  eye: /^aa?nkh$/,
  skin: /^(chamdi|twacha)$/,
  worms: /^kee?d[ea]$/,
  weakness: /^kamzori$/,
};

const words = (text: string): string[] => canonicalText(tokenize(text)).split(' ').filter(Boolean);

const isSaid = (word: string, spoken: string): boolean =>
  word === spoken ||
  (SAID_IN_HINDI[word]?.test(spoken) ?? false) ||
  (word.length > 3 && trigramSimilarity(word, spoken) >= SAME_WORD);

/** Said to be absent: "fracture nahi lag raha", "PCOS ka koi sign nahi hai", "pneumonia jaisa kuch nahi". */
const RULED_OUT =
  /^((toh|to|ka|ki|ke|koi|kuch|sign|jaisa|jaisi|bhi|bilkul|hai) )*(nahi|nahin|not|negative)\b/;
const RULED_OUT_BEFORE = /\b(no|not|without|rule out|ruled out)( \w+)?$/;

/** Every word of the diagnosis is in the quote, as something the doctor found, not asked or ruled out. */
export function diagnosisWasNamed(diagnosis: string, quote: string): boolean {
  const named = words(diagnosis).filter((w) => !JOINING.test(w));
  if (named.length === 0) return false;
  return clausesOf(quote).some((clause) => {
    if (isQuestion(clause)) return false;
    const spoken = words(clause);
    const at = named.map((word) => spoken.findIndex((s) => isSaid(word, s)));
    if (at.includes(-1)) return false;
    const after = spoken.slice(Math.max(...at) + 1).join(' ');
    const before = spoken.slice(0, Math.min(...at)).join(' ');
    return !RULED_OUT.test(after) && !RULED_OUT_BEFORE.test(before);
  });
}

/** Sentences, and the pieces that the model joined with " ... ". "9.4" is not an end. */
function clausesOf(quote: string): string[] {
  return (quote.match(/(?:[^.?!।…]|\.(?=\d))+[.?!।…]*/gu) ?? [])
    .map((c) => c.trim())
    .filter((c) => tokenize(c).length > 0);
}

/** An order the doctor gives. */
const ORDER =
  /\b(lena|leni|lene|lijiye|lo|dena|deni|dijiye|do|karna|karni|karo|kijiye|rakhna|rakho|rakhiye|rehna|raho|lagana|lagao|khana|khao|khaiye|piyo|peena|pilana|pehno|pehniye|sona|jana|chahiye|take|use|apply|drink|eat|do|keep|avoid)\b/;

function isQuestion(clause: string): boolean {
  if (/\?\s*$/.test(clause)) return true;
  const said = tokenize(clause).join(' ');
  return /\bkya$/.test(said) || (/\bkya\b/.test(said) && !ORDER.test(said));
}

/** "ab strict parhez karunga": the patient promises, the doctor does not advise. */
const PROMISE = /\b\w+(u|oo)ng[ai]\b/;

const SAYS_NO = /\b(mat|nahi|nahin|never|not|don t|do not)\b( \w+)?/g;
/** Words that keep a "no" in the note, in English or Hinglish. */
const NOTE_SAYS_NO =
  /\b(no|not|don|dont|never|avoid|stop|without|skip|skipping|less|reduce|limit|cut|mat|nahi|nahin|na|band|bina|kam|bach\w*)\b/;

/** Any letter that is not Roman. */
const OTHER_SCRIPT = /[^\P{L}\p{Script=Latin}]/u;

/** The doctor told the patient to do this: not a question, a promise, or something refused. */
export function adviceWasGiven(advice: string, quote: string): boolean {
  const told = clausesOf(quote).filter(
    (c) => !isQuestion(c) && !PROMISE.test(tokenize(c).join(' ')),
  );
  if (told.length === 0) return false;
  const said = told.map((c) => tokenize(c).join(' ')).join(' ');
  const rest = said.replace(SAYS_NO, ' ');
  const onlyRefused = rest !== said && !ORDER.test(rest);
  // A note in other letters can't be compared; it is not left out for that.
  return !onlyRefused || OTHER_SCRIPT.test(advice) || NOTE_SAYS_NO.test(tokenize(advice).join(' '));
}

/** "woh ECG wali slip counter pe de do": an errand for the staff, about somebody else. */
const ERRAND =
  /\b(slip|counter|reception|tray)\b.*\b(do|dena|dijiye|bhejo|rakho)\b|\breport whatsapp\b/;

export const isErrand = (quote: string): boolean => ERRAND.test(tokenize(quote).join(' '));

/** A note in Hindi, Urdu or Gujarati letters becomes the doctor's own words, when those are in Roman. */
export function readable(text: string, quote: string | null): string {
  return quote !== null && OTHER_SCRIPT.test(text) && !OTHER_SCRIPT.test(quote) ? quote : text;
}
