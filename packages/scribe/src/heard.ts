// Was this medicine's name really said? Pure TypeScript, no LLM (T-122). A live model once wrote
// "Montek LC Kid" where the doctor said "Montair LC". Both are real products, so the drug master
// alone can't notice it.
import { trigramSimilarity, type DrugMatcher } from './matcher';
import { baseKey, numbersInTokens, tokenize, tokenNumber } from './tokens';

/** From this likeness on, a different spelling still counts as said ("Augmenting 625"). */
export const NAME_HEARD_MIN = 0.6;
/** Below this, no spoken words look like the name at all. */
const NAME_FOUND_MIN = 0.3;
/** "doro" for Dolo, "montare lc" for Montek LC Kid: little more than the start is shared. */
const SAME_START = 0.15;
const NEAR = 10;
/** Words that count or measure: "sachet" and "ek" are never the medicine's name (T-125). */
const COUNTED =
  /^(goli|goliy?aa?n?|tablets?|tab|capsules?|cap|sachets?|packets?|puffs?|boond|drops?|chamm?ach|spoons?|scoops?|ml|litres?|liters?|cup|glass|times?|baar|bar|din|days?|hafte|hafta|weeks?|mahine|mahina|months?|ghante|ghanta|hours?)$/;
const nameless = (tokens: readonly string[], from: number, to: number): boolean => {
  for (let i = from; i < to; i += 1) {
    const word = tokens[i] ?? '';
    if (!COUNTED.test(word) && tokenNumber(tokens, i) === null) return false;
  }
  return true;
};

/** "foracort" in "Foracort 200 inhaler" is said with its strength; "ek" in "ORS 1 packet" is not one. */
function withStrength(tokens: readonly string[], to: number): string {
  const next = tokens[to] ?? '';
  return /^\d+(\.\d+)?$/.test(next) && !COUNTED.test(tokens[to + 1] ?? '') ? ` ${next}` : '';
}

interface Phrase {
  from: number;
  words: string;
  key: string;
}
interface Fit {
  like: number;
  phrase: Phrase | null;
}

export type HeardName =
  /** Said, as itself or in a spelling very close to it. */
  | { verdict: 'heard' }
  /** Nothing fits the spoken words better, but they differ: the doctor confirms. */
  | { verdict: 'unsure' }
  /** Not what was said. `words` = the spoken words that name a medicine, when there are any. */
  | { verdict: 'not_said'; words: string | null };

/** Every run of spoken words that could be a name: "azi thral" is Azithral in two words. */
function phrasesOf(tokens: readonly string[], longest: number): Phrase[] {
  const out: Phrase[] = [];
  for (let from = 0; from < tokens.length; from += 1) {
    for (let to = from + 1; to <= Math.min(tokens.length, from + longest); to += 1) {
      const words = tokens.slice(from, to).join(' ');
      const key = baseKey(words);
      if (key === '' || baseKey(tokens[to - 1] ?? '') === '' || nameless(tokens, from, to))
        continue;
      out.push({ from, words: words + withStrength(tokens, to), key });
    }
  }
  return out;
}

function fit(name: string, phrases: readonly Phrase[]): Fit {
  const key = baseKey(name);
  let best: Fit = { like: 0, phrase: null };
  for (const phrase of phrases) {
    const like = phrase.key === key ? 1 : trigramSimilarity(phrase.key, key);
    if (like > best.like) best = { like, phrase };
  }
  return best;
}

/** `spoken`: the words of the line that the row's quote comes from. */
export async function heardName(
  brand: string,
  spoken: readonly string[],
  matcher: DrugMatcher,
): Promise<HeardName> {
  const key = baseKey(brand);
  const phrases = phrasesOf(spoken, tokenize(brand).length + 2);
  const own = fit(brand, phrases);
  const at = own.phrase?.from;
  // What else could these words be? Products near the name, and near the words it stands for.
  const probes =
    own.like === 1 ? [brand] : [brand, ...phrases.filter((p) => p.from === at).map((p) => p.words)];
  const near = (await Promise.all(probes.map((p) => matcher.match(p, NEAR)))).flat();
  const said = numbersInTokens(spoken);
  let rival: Fit = { like: 0, phrase: null };
  for (const other of new Set(near.map((c) => c.drug.brand))) {
    const otherKey = baseKey(other);
    if (otherKey === key || otherKey === '') continue;
    // "Pan" alone is not Pan 40.
    if (!(other.match(/\d+(?:\.\d+)?/g) ?? []).every((n) => said.has(Number(n)))) continue;
    const its = fit(other, phrases);
    // "Glycomet GP" was said, so "Glycomet" was not, although its letters are in there.
    const better = its.like > own.like || (its.like === 1 && otherKey.startsWith(key));
    if (better && its.like > rival.like) rival = its;
  }
  if (rival.phrase !== null) {
    // The words stand in for the name only when they sound like it, or are a medicine's exact name.
    // A quote with no name in it ("mila kar dena hai") would otherwise become the medicine.
    const isName = rival.like === 1 || trigramSimilarity(rival.phrase.key, key) >= SAME_START;
    return { verdict: 'not_said', words: isName ? rival.phrase.words : null };
  }
  if (own.like === 1) return { verdict: 'heard' };
  // "Telma" is not enough for "Telma H".
  const onlyPart = own.phrase !== null && key.startsWith(own.phrase.key);
  if (own.like >= NAME_HEARD_MIN && !onlyPart) return { verdict: 'heard' };
  if (own.like >= NAME_FOUND_MIN) return { verdict: 'unsure' };
  return { verdict: 'not_said', words: null };
}
