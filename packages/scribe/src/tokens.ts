// Text helpers for the deterministic post-processor (T-021). Pure: no LLM, no clock, no I/O.

import { asciiDigits, romanWord } from './devanagari';

/** Lower-case word tokens (letters, digits, decimals); Hindi count and cue words come out Roman. "Dolo-650, ek goli." → ["dolo", "650", "ek", "goli"]. */
export function tokenize(text: string): string[] {
  return (
    asciiDigits(text)
      .toLowerCase()
      .normalize('NFKC')
      .replace(/(\d)\/(\d)/g, '$1slash$2')
      // Split letters from digits: "GP2" → "gp 2", "500mg" → "500 mg", "q8h" → "q 8 h".
      .replace(/(\p{L})(\d)/gu, '$1 $2')
      .replace(/(\d)(\p{L})/gu, '$1 $2')
      .split(/[^\p{L}\p{M}\p{N}.]+/u)
      .map((t) => t.replace(/^\.+|\.+$/g, '').replace('slash', '/'))
      .filter((t) => t !== '')
      .map(romanWord)
  );
}

/*
 * Spoken numbers (English, Hindi/Hinglish romanised). Only what an OPD doctor says aloud for a
 * count, strength or duration. `do` (2) is handled separately because it is also the verb "give".
 */
const WORDS: Readonly<Record<string, number>> = {
  zero: 0,
  shunya: 0,
  half: 0.5,
  aadha: 0.5,
  aadhi: 0.5,
  adha: 0.5,
  adhi: 0.5,
  dedh: 1.5,
  dhai: 2.5,
  one: 1,
  ek: 1,
  single: 1,
  two: 2,
  three: 3,
  teen: 3,
  tin: 3,
  four: 4,
  char: 4,
  chaar: 4,
  five: 5,
  paanch: 5,
  panch: 5,
  six: 6,
  chhe: 6,
  chhah: 6,
  cheh: 6,
  seven: 7,
  saat: 7,
  sat: 7,
  eight: 8,
  aath: 8,
  ath: 8,
  nine: 9,
  nau: 9,
  ten: 10,
  das: 10,
  eleven: 11,
  gyarah: 11,
  twelve: 12,
  barah: 12,
  baarah: 12,
  fourteen: 14,
  chaudah: 14,
  fifteen: 15,
  pandrah: 15,
  pandra: 15,
  twenty: 20,
  bees: 20,
  thirty: 30,
  tees: 30,
  forty: 40,
  chaalis: 40,
  chalis: 40,
  fifty: 50,
  pachaas: 50,
  pachas: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  hundred: 100,
  sau: 100,
};

/** Words before `do` that make it the verb "give/do" (de do, kar do, likh do …), not the number 2. */
const DO_VERB_BEFORE: ReadonlySet<string> = new Set([
  'de',
  'kar',
  'likh',
  'le',
  'bata',
  'dikha',
  'rakh',
  'chala',
  'laga',
  'lagwa',
  'khila',
  'pila',
  'bhej',
  'chhod',
  'band',
  'ho',
  'karwa',
  'kara',
  'mangwa',
  'nikal',
]);
const DO_ENGLISH_AFTER: ReadonlySet<string> = new Set(['not', 'this', 'it', 'that', 'you']);

/**
 * Short spellings of teen, saat and aath that are also medicine names ("Sat Isabgol", "Acipro Tin",
 * "ATH-MR"). They count only right before a unit of time, and never in "Acipro Tin din mein ek
 * baar", where the word is the name and "din mein" means per day.
 */
const NAME_OR_NUMBER: ReadonlySet<string> = new Set(['tin', 'sat', 'ath']);
const TIME_UNIT =
  /^(din|dino|dinon|days?|hafte|hafta|hafton|weeks?|mahine|mahina|mahino|mahinon|months?|ghante|ghanta|ghanton|hours?|baar|bar|times?)$/;

function isNameHere(tokens: readonly string[], i: number): boolean {
  if (!NAME_OR_NUMBER.has(tokens[i] ?? '')) return false;
  const next = tokens[i + 1] ?? '';
  const perPeriod =
    !/^(baar|bar|times?)$/.test(next) && /^(mein|me|main)$/.test(tokens[i + 2] ?? '');
  return !TIME_UNIT.test(next) || perPeriod;
}

const TENS = new Set([20, 30, 40, 50, 60, 70, 80, 90]);

/**
 * Numbers in a token list, as a set of canonical values. Digits ("650", "0.5", "1/2"), number words
 * ("teen", "half") and spoken strengths ("six fifty" → 650, also 6 and 50) all count.
 */
export function numbersInTokens(tokens: readonly string[]): Set<number> {
  const out = new Set<number>();
  const values: (number | null)[] = tokens.map((_, i) => tokenNumber(tokens, i));
  values.forEach((v, i) => {
    if (v === null) return;
    out.add(v);
    // "50/500" (Janumet) is two strengths as well as a fraction.
    for (const part of (tokens[i] ?? '').split('/')) {
      if (/^\d+(\.\d+)?$/.test(part) && part !== tokens[i]) out.add(Number(part));
    }
    // "six fifty" → 650, "four hundred" → 400.
    const next = values[i + 1];
    if (next != null && Number.isInteger(v) && v >= 1 && v <= 9) {
      if (TENS.has(next) || (next >= 10 && next <= 19)) out.add(v * 100 + next);
      if (next === 100) out.add(v * 100);
    }
    // "twenty five" → 25.
    if (next != null && TENS.has(v) && Number.isInteger(next) && next >= 1 && next <= 9) {
      out.add(v + next);
    }
  });
  return out;
}

/** Tokens with every spoken number replaced by its digits: ["din", "mein", "do", "baar"] → "din mein 2 baar". */
export function canonicalText(tokens: readonly string[]): string {
  return tokens
    .map((t, i) => {
      const n = tokenNumber(tokens, i);
      return n === null ? t : String(n);
    })
    .join(' ');
}

export function tokenNumber(tokens: readonly string[], i: number): number | null {
  const t = tokens[i] ?? '';
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const frac = /^(\d+)\/(\d+)$/.exec(t);
  if (frac) {
    const den = Number(frac[2]);
    return den === 0 ? null : Number(frac[1]) / den;
  }
  if (t === 'do') {
    const before = tokens[i - 1];
    const after = tokens[i + 1];
    if (before !== undefined && DO_VERB_BEFORE.has(before)) return null;
    if (after !== undefined && DO_ENGLISH_AFTER.has(after)) return null;
    return 2;
  }
  if (isNameHere(tokens, i)) return null;
  return Object.hasOwn(WORDS, t) ? (WORDS[t] ?? null) : null;
}

/** Numbers in a model-written value ("1-0-1" → [1, 0, 1], "1/2 tablet" → [0.5]). */
export function numbersInValue(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/(\d+)\/(\d+)|\d+(?:\.\d+)?/g)) {
    if (m[1] !== undefined && m[2] !== undefined) {
      const den = Number(m[2]);
      if (den !== 0) out.push(Number(m[1]) / den);
    } else {
      out.push(Number(m[0]));
    }
  }
  return out;
}

/** Words that stand for a number in a dose (no digits): "half tablet" → 0.5. */
export function wordNumbersInValue(text: string): number[] {
  return tokenize(text)
    .map((t) => (Object.hasOwn(WORDS, t) ? (WORDS[t] ?? null) : null))
    .filter((n): n is number => n !== null);
}

const FORM_WORDS: ReadonlySet<string> = new Set([
  'tab',
  'tabs',
  'tablet',
  'tablets',
  'cap',
  'caps',
  'capsule',
  'capsules',
  'syp',
  'syrup',
  'susp',
  'suspension',
  'inj',
  'injection',
  'drop',
  'drops',
  'mg',
  'mcg',
  'ml',
  'gm',
]);

/** Letters-only brand key without form words: "Tab. Pan-D 40" → "pand", "Glycomet GP2" → "glycometgp". */
export function baseKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/(\d)(mg|mcg|ml|gm)\b/g, '$1 $2')
    .split(/[^a-z0-9]+/)
    .filter((t) => t !== '' && !FORM_WORDS.has(t))
    .join('')
    .replace(/[^a-z]+/g, '');
}
