// Post-extraction deterministic brand spelling correction (T-125 step 3).
// Pure TypeScript, zero I/O, zero logging. Fixes obvious vowel/spelling typos
// ("Zental 400" → "Zentel 400", "Azeetral 500" → "Azithral 500") against the
// doctor's formulary first, then COMMON_BRANDS. Refuses any change that could
// merge two different medicines, strengths, or variant suffixes.
import { baseKey } from './tokens';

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
  'mg',
  'mcg',
  'ml',
  'gm',
]);

const SUFFIX_WORDS: ReadonlySet<string> = new Set([
  'd',
  'h',
  'p',
  'sp',
  'lc',
  'ls',
  'fx',
  'am',
  'gp',
  'cv',
  'tz',
  'oz',
  'xl',
  'sr',
  'cr',
  'dt',
  'mr',
  'av',
  'nt',
  'xt',
  'hd',
  'rd',
  'sl',
  'bm',
  'dx',
  'ac',
  'ct',
  'v',
  'b',
  'c',
  'n',
  'f',
  'm',
  'l',
  'o',
  's',
  'g',
  'k',
  'z',
  'dsr',
  'czs',
  'cms',
  'plus',
  'duo',
  'forte',
  'kid',
  'junior',
  'gold',
  'gel',
  'cream',
  'lotion',
  'emulgel',
  'inhaler',
  'drops',
  'drop',
  'sachet',
  'powder',
]);

interface BrandParts {
  headWords: string[];
  suffixTokens: string[];
  numbers: string[];
}

function parseBrandParts(name: string): BrandParts {
  const tokens = name
    .toLowerCase()
    .replace(/(\p{L})(\d)/gu, '$1 $2')
    .replace(/(\d)(\p{L})/gu, '$1 $2')
    .split(/[^a-z0-9.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t !== '' && !FORM_WORDS.has(t));

  const numbers: string[] = [];
  const alpha: string[] = [];
  for (const token of tokens) {
    if (/^\d+(?:\.\d+)?$/.test(token)) {
      numbers.push(token);
    } else if (/^[a-z]+$/.test(token)) {
      alpha.push(token);
    }
  }

  const suffixTokens: string[] = [];
  while (alpha.length > 1) {
    const last = alpha[alpha.length - 1] ?? '';
    if (last.length <= 2 || SUFFIX_WORDS.has(last)) {
      suffixTokens.unshift(last);
      alpha.pop();
    } else {
      break;
    }
  }

  return { headWords: alpha, suffixTokens, numbers };
}

/** Consonant skeleton so vowel typos match while distinct medicines stay apart. */
function brandSound(word: string): string {
  const plain = word
    .replace(/ph/g, 'f')
    .replace(/tion/g, 'sion')
    .replace(/(ck|q|c(?![eiy]))/g, 'k')
    .replace(/[cz]/g, 's')
    .replace(/w/g, 'v');
  const first = /[aeiou]/.test(plain.charAt(0)) ? 'a' : plain.charAt(0);
  const rest = plain.slice(1).replace(/[aeiouyh]/g, '');
  return (first + rest).replace(/(.)\1+/g, '$1');
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const curr: number[] = [i];
    for (let j = 1; j <= n; j += 1) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      curr.push(Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost));
    }
    prev = curr;
  }
  return prev[n] ?? Math.max(m, n);
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * True only when `targetName` is strictly a spelling fix for `heardBrand` — same
 * qualifier suffixes, compatible strength numbers, identical phonetic consonant
 * skeleton (length ≥ 3), and tiny edit distance on head word(s) (length ≥ 4).
 */
export function isSafeSpellingFix(heardBrand: string, targetName: string): boolean {
  if (baseKey(heardBrand) === '' || baseKey(targetName) === '') return false;
  if (baseKey(heardBrand) === baseKey(targetName)) return false;

  const heard = parseBrandParts(heardBrand);
  const target = parseBrandParts(targetName);
  if (heard.headWords.length === 0 || target.headWords.length === 0) return false;
  if (heard.headWords.length !== target.headWords.length) return false;

  // Never change strength numbers. A bare target ("Zentel") may fix "Zental 400" while keeping 400.
  if (target.numbers.length > 0 && !sameList(heard.numbers, target.numbers)) return false;

  // Never drop, add, or swap variant suffixes (Pan ≠ Pan-D, Telma ≠ Telma H, Betnovate N ≠ C).
  if (!sameList(heard.suffixTokens, target.suffixTokens)) return false;

  const h = heard.headWords.join('');
  const t = target.headWords.join('');
  if (h.length < 4 || t.length < 4) return false;

  const sh = brandSound(h);
  const st = brandSound(t);
  if (sh.length < 3 || st.length < 3 || sh !== st) return false;

  // Fold common Roman Hindi vowel/aspiration spellings ("azeetral" ~ "azithral")
  // only after the strict consonant skeleton already matched identically.
  const foldRoman = (w: string) =>
    w
      .replace(/([tdkgpb])h/g, '$1')
      .replace(/ee/g, 'i')
      .replace(/oo/g, 'u');
  const fh = foldRoman(h);
  const ft = foldRoman(t);
  const maxDist = Math.min(fh.length, ft.length) <= 5 ? 1 : 2;
  return levenshtein(fh, ft) <= maxDist;
}

export interface SpellingPools {
  formulary?: readonly string[];
  spellings?: readonly string[];
}

function resolveInPool(heardBrand: string, pool: readonly string[]): string | null {
  const heard = parseBrandParts(heardBrand);
  const byBase = new Map<string, string[]>();

  for (const raw of pool) {
    const candidate = raw.trim();
    if (!candidate || !isSafeSpellingFix(heardBrand, candidate)) continue;
    const key = baseKey(candidate);
    const list = byBase.get(key) ?? [];
    list.push(candidate);
    byBase.set(key, list);
  }

  // Must map to a single unambiguous brand family.
  if (byBase.size !== 1) return null;

  const matches = [...byBase.values()][0] ?? [];
  // Prefer an exact strength match when the pool lists multiple strengths.
  const exactStrength = matches.find((m) => sameList(parseBrandParts(m).numbers, heard.numbers));
  if (exactStrength) return exactStrength;

  // Otherwise take the bare brand entry and preserve the heard strength numbers.
  const bare = matches.find((m) => parseBrandParts(m).numbers.length === 0);
  if (!bare) return null;
  return heard.numbers.length > 0 ? `${bare} ${heard.numbers.join(' ')}` : bare;
}

/**
 * Returns a spelling-corrected brand name when exactly one unambiguous safe fix
 * exists (doctor's `formulary` checked first, then `spellings`). Returns `null`
 * otherwise so callers leave the heard string untouched.
 */
export function correctBrandSpelling(brand: string, pools: SpellingPools): string | null {
  if (pools.formulary && pools.formulary.length > 0) {
    const fromFormulary = resolveInPool(brand, pools.formulary);
    if (fromFormulary !== null) return fromFormulary;
  }
  if (pools.spellings && pools.spellings.length > 0) {
    return resolveInPool(brand, pools.spellings);
  }
  return null;
}
