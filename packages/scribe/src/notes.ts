// The notes around the medicines: diagnosis, advice, tests. Pure TypeScript, no LLM (AGENTS Part A:
// the AI never proposes a diagnosis). A live model wrote "Hypothyroidism" where the doctor only read
// out a TSH value, and "use warm mustard oil" where the patient asked and the doctor said no. What
// can't be shown to be the doctor's is left out, and the doctor types it.
import { canonicalText, tokenize } from './tokens';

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

/**
 * How a word sounds without its vowels, so a misheard spelling passes ("haipothyroidism",
 * "gastroentritis", "faringitis") and another illness does not: "hyperthyroidism" for
 * "hypothyroidism", "bronchiolitis" for "bronchitis". A likeness score lets those through.
 */
function sound(word: string): string {
  const plain = word
    .replace(/ph/g, 'f')
    .replace(/tion/g, 'sion')
    .replace(/(ck|q|c(?![eiy]))/g, 'k')
    .replace(/[cz]/g, 's')
    .replace(/w/g, 'v');
  const rest = plain.slice(1).replace(/[aeiouyh]/g, '');
  const first = /[aeiou]/.test(plain.charAt(0)) ? 'a' : plain.charAt(0);
  return (first + rest).replace(/(.)\1+/g, '$1');
}

const isSaid = (word: string, spoken: string): boolean =>
  word === spoken ||
  (SAID_IN_HINDI[word]?.test(spoken) ?? false) ||
  (sound(word).length > 2 && sound(word) === sound(spoken));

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
