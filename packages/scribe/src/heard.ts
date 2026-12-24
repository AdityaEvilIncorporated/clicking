// Was this medicine's name really said? Pure TypeScript, no LLM (T-122). A live model once wrote
// "Montek LC Kid" where the doctor said "Montair LC". Both are real products, so the drug master
// alone can't notice it.
import { trigramSimilarity, type DrugMatcher } from './matcher';
import { baseKey, numbersInTokens, tokenize } from './tokens';

/** From this likeness on, a different spelling still counts as said ("Augmenting 625"). */
export const NAME_HEARD_MIN = 0.6;
/** Below this, no spoken words look like the name at all. */
const NAME_FOUND_MIN = 0.3;
const NEAR = 10;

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
      if (key !== '' && baseKey(tokens[to - 1] ?? '') !== '') out.push({ from, words, key });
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
  if (rival.phrase !== null) return { verdict: 'not_said', words: rival.phrase.words };
  if (own.like === 1) return { verdict: 'heard' };
  // "Telma" is not enough for "Telma H".
  const onlyPart = own.phrase !== null && key.startsWith(own.phrase.key);
  if (own.like >= NAME_HEARD_MIN && !onlyPart) return { verdict: 'heard' };
  if (own.like >= NAME_FOUND_MIN) return { verdict: 'unsure' };
  return { verdict: 'not_said', words: null };
}
