// Reads the Common Drug Codes for India (CDCI) flat files: tab-separated text in, brands out
// (T-057). Pure, so the admin page runs it in the browser: the files never leave the computer
// whole. A line that can't be read safely is listed and left out, never guessed.
import { withOneName } from '@clinic-os/safety';
import { CDCI_FILES, IGNORED_FILES, type CdciFile } from './cdci-columns';

export interface CdciBrand {
  brand_name: string;
  product_name: string | null;
  cdci_code: string;
  generic_salt: string;
  strength: string | null;
  dosage_form: string | null;
  manufacturer: string | null;
  ingredients: { salt: string; strength_mg: number | null }[];
}

export interface LeftOut {
  file: string;
  line: number;
  name: string;
  reason: string;
}

export interface CdciResult {
  brands: CdciBrand[];
  leftOut: LeftOut[];
}

/** The files as a whole can't be used: one is missing, or its headings are not the expected ones. */
export class CdciFormatError extends Error {
  override readonly name = 'CdciFormatError';
}

const squash = (s: string): string => s.trim().replace(/\s+/g, ' ');
const headingKey = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const brandKey = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
/** Drops SNOMED's kind of thing at the end: "Paracetamol (substance)". */
const plainTerm = (s: string): string =>
  squash(s.replace(/\s*\((?:[a-z ]*(?:substance|product|drug|form|supplier|name))\)\s*$/i, ''));

// ───────────── Tables ─────────────

interface Line {
  line: number;
  cells: Record<string, string>;
}

function readTable(kind: CdciFile, text: string): Line[] {
  const { label, columns } = CDCI_FILES[kind];
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const headings = (lines[0] ?? '').split('\t').map((h) => h.trim());
  while (headings.length > 0 && headings[headings.length - 1] === '') headings.pop();
  if (headings.length < 2) {
    throw new CdciFormatError(`${label}: this is not a tab-separated file with headings.`);
  }
  const keys = headings.map(headingKey);
  const at: [string, number][] = [];
  for (const [field, name] of Object.entries<string>(columns)) {
    const index = keys.indexOf(headingKey(name));
    if (index < 0) {
      throw new CdciFormatError(
        `${label}: no column "${name}". The headings are: ${headings.join(', ')}.`,
      );
    }
    at.push([field, index]);
  }
  const out: Line[] = [];
  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    if (raw.trim() === '') continue;
    const cells = raw.split('\t');
    // The real files end each line with one more, empty cell than the headings have. Any other extra
    // or missing cell means a stray tab or line break, and such a line can't be read.
    out.push({
      line: i + 1,
      cells:
        cells.length >= headings.length && cells.slice(headings.length).every((c) => c === '')
          ? Object.fromEntries(at.map(([field, index]) => [field, squash(cells[index] ?? '')]))
          : {},
    });
  }
  if (out.length === 0) throw new CdciFormatError(`${label}: the file has no lines.`);
  return out;
}

/** id → name. An id given twice with different names is unusable. */
function names(lines: Line[]): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const l of lines) {
    const { id, name } = l.cells;
    if (!id || !name) continue;
    const clean = plainTerm(name);
    map.set(id, map.has(id) && map.get(id) !== clean ? null : clean);
  }
  return map;
}

// ───────────── Strengths ─────────────

const MG: Readonly<Record<string, number>> = {
  mg: 1,
  milligram: 1,
  ng: 0.000001,
  nanogram: 0.000001,
  mcg: 0.001,
  microgram: 0.001,
  ug: 0.001,
  µg: 0.001,
  μg: 0.001,
  g: 1000,
  gm: 1000,
  gram: 1000,
};
const NUMBER = String.raw`\d+(?:,\d{2,3})*(?:\.\d+)?`;
const UNIT = String.raw`milligrams?|micrograms?|nanograms?|ng|grams?|millilitres?|milliliters?|million\s+(?:iu|units?)|miu|international\s+units?|microlit(?:er|re)s?|mg|mcg|µg|μg|ug|ul|µl|μl|gm|g|ml|l|iu|units?|meq|mmol|%`;
const PER = String.raw`\s*(?:\/|per\s)\s*(?:(${NUMBER})\s*)?(ml|millilitres?|milliliters?|mg|gm|g|grams?|h|hours?|l|litres?|tablets?|capsules?|each|unit dose|dose|actuations?|puffs?|sachets?|vials?|ampoules?|ampules?|suppositor(?:y|ies)|patch(?:es)?)(?![a-z])`;
const STRENGTH = new RegExp(
  String.raw`(${NUMBER})\s*(${UNIT})(?![a-z])(?:\s*w\/[wv]|\s*v\/v)?(?:${PER})?`,
  'gi',
);
const ONE_ITEM = /^(tablet|capsule|each|unit dose|dose|actuation|puff|sachet|suppositor)/i;
const LIQUID =
  /\b(syrup|suspension|solution|elixir|drops?|liquid|linctus|injection|infusion|emulsion)\b/i;

interface Strength {
  start: number;
  end: number;
  label: string;
  /** mg in one tablet, capsule, puff or ml. null when that can't be said. */
  mg: number | null;
}

const toNumber = (s: string): number => Number(s.replace(/,/g, ''));

/** Every amount in a generic's name. A liquid counts in ml, so it needs an amount "per ml". */
function strengthsIn(text: string, liquid: boolean): Strength[] {
  return [...text.matchAll(STRENGTH)].map((m) => {
    const unit = (m[2] ?? '').toLowerCase().replace(/s$/, '');
    const factor = MG[unit];
    const per = (m[4] ?? '').toLowerCase();
    const count = m[3] === undefined ? 1 : toNumber(m[3]);
    let mg: number | null = null;
    if (factor !== undefined && count > 0) {
      const amount = toNumber(m[1] ?? '') * factor;
      if (/^(ml|millilit)/.test(per)) mg = amount / count;
      else if (!liquid && (per === '' || (count === 1 && ONE_ITEM.test(per)))) mg = amount;
    }
    return {
      start: m.index,
      end: m.index + m[0].length,
      // "5 mg/1 each" is 5 mg, "10 mg/1 g" is 10 mg/g.
      label: squash(m[0])
        .replace(/\/1 each$/i, '')
        .replace(/\/1 (?=[a-z])/i, '/'),
      mg: mg !== null && mg > 0 ? Math.round(mg * 1e9) / 1e9 : null,
    };
  });
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Gives each substance its own amount: the one that follows its name, before the next substance.
 * Returns a reason instead when any name or amount is left over, or when it is not clear whose
 * amount it is.
 */
function readIngredients(
  genericName: string,
  substances: readonly string[],
  liquid: boolean,
): { ingredients: CdciBrand['ingredients']; strength: string | null } | string {
  const text = genericName.toLowerCase();
  // Read from the name as written: "mIU" (million units here) must not turn into "miu".
  const amounts = strengthsIn(genericName, liquid);
  // Longest first, so "amoxicillin" is not found inside "amoxicillin trihydrate".
  const taken: { salt: string; start: number; end: number }[] = [];
  for (const salt of [...substances].sort((a, b) => b.length - a.length)) {
    const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(salt)}(?![a-z0-9])`, 'g');
    const hits = [...text.matchAll(re)]
      .map((m) => ({ salt, start: m.index, end: m.index + salt.length }))
      .filter((h) => !taken.some((t) => h.start < t.end && t.start < h.end));
    const hit = hits[0];
    if (!hit) {
      if (amounts.length === 0 && substances.length === 1) break; // named differently, no amount
      return `the substance "${salt}" is not in the generic's name`;
    }
    // "Ceftazidime anhydrous (as ceftazidime) 1 g" names one substance once, with its form.
    const [, again] = hits;
    if (
      hits.length === 2 &&
      again &&
      /^ (?:anhydrous|\w*hydrate) \(as $/.test(text.slice(hit.end, again.start)) &&
      text[again.end] === ')'
    ) {
      taken.push({ ...hit, end: again.end + 1 });
      continue;
    }
    if (hits.length > 1) return `the substance "${salt}" is named twice`;
    taken.push(hit);
  }
  taken.sort((a, b) => a.start - b.start);
  // A number that is not part of a strength we read could be an amount in an unknown unit.
  let rest = text;
  for (const a of [...taken, ...amounts].sort((x, y) => y.start - x.start)) {
    rest = rest.slice(0, a.start) + ' '.repeat(a.end - a.start) + rest.slice(a.end);
  }
  if (/\d/.test(rest)) return 'a number that is not a known strength';
  if (amounts.length === 0) {
    return { ingredients: substances.map((salt) => ({ salt, strength_mg: null })), strength: null };
  }
  const used = new Set<Strength>();
  const ingredients: CdciBrand['ingredients'] = [];
  const labels: string[] = [];
  for (const [i, t] of taken.entries()) {
    const next = taken[i + 1]?.start ?? text.length;
    const mine = amounts.filter((a) => a.start >= t.end && a.end <= next);
    const amount = mine[0];
    if (!amount) return `no strength for "${t.salt}"`;
    if (mine.length > 1) return `more than one strength for "${t.salt}"`;
    used.add(amount);
    ingredients.push({ salt: t.salt, strength_mg: amount.mg });
    labels.push(amount.label);
  }
  if (used.size !== amounts.length) return 'a strength without a substance';
  return { ingredients, strength: labels.join(' + ') };
}

// ───────────── Generics ─────────────

interface Generic {
  generic_salt: string;
  strength: string | null;
  form: string | null;
  ingredients: CdciBrand['ingredients'];
}

const FORM_NOISE = /^conventional release\s+/i;

function readGenerics(
  lines: Line[],
  substances: Map<string, string | null>,
  forms: Map<string, string | null>,
): Map<string, Generic | string> {
  const grouped = new Map<
    string,
    { name: string; form: string; subs: Set<string>; bad?: string }
  >();
  for (const l of lines) {
    const { id, name, substance, form = '' } = l.cells;
    if (!id || !name) continue;
    const clean = withOneName(plainTerm(name));
    const g = grouped.get(id) ?? { name: clean, form, subs: new Set<string>() };
    if (g.name !== clean || g.form !== form) g.bad = 'its generic is listed twice, differently';
    for (const s of (substance ?? '').split(/[^0-9a-z]+/i)) if (s !== '') g.subs.add(s);
    grouped.set(id, g);
  }
  const generics = new Map<string, Generic | string>();
  for (const [id, g] of grouped) {
    const salts = [...g.subs].map((s) => withOneName(substances.get(s)?.toLowerCase() ?? ''));
    if (g.bad) generics.set(id, g.bad);
    else if (salts.length === 0) generics.set(id, 'its generic has no substance');
    else if (salts.some((s) => !s)) {
      generics.set(id, 'its generic has a substance that is not in the Substance Master');
    } else if (!forms.get(g.form)) {
      generics.set(id, 'its form is not in the Drug Form Master');
    } else {
      const form = forms.get(g.form)?.toLowerCase().replace(FORM_NOISE, '') ?? null;
      const read = readIngredients(
        g.name,
        [...new Set(salts as string[])],
        LIQUID.test(`${form ?? ''} ${g.name}`),
      );
      generics.set(
        id,
        typeof read === 'string'
          ? `${read} ("${g.name}")`
          : {
              ...read,
              generic_salt: read.ingredients.map((i) => i.salt).join(' + '),
              form,
            },
      );
    }
  }
  return generics;
}

// ───────────── Brands ─────────────

type Draft = CdciBrand & {
  line: number;
  /** The strength in two units, for a brand whose name could be taken for another strength. */
  clearStrength?: string;
};

/**
 * "Thyrofake 12.5 mcg" and "Thyrofake 125 mcg" are one name to the search, which reads letters and
 * digits only. The one with the decimal point also gets its strength in the other unit.
 */
function markLookAlikes(drafts: readonly Draft[]): void {
  const numbers = (d: Draft): string => (d.strength ?? '').match(/\d+(\.\d+)?/g)?.join(' ') ?? '';
  for (const mine of groupBy(drafts, (d) => longerNames(d)[0] ?? d.brand_name)) {
    if (new Set(mine.map(numbers)).size < 2) continue;
    for (const d of mine) {
      if (!d.strength?.includes('.') || d.ingredients.some((i) => i.strength_mg === null)) continue;
      const micro = /mcg|microgram/i.test(d.strength);
      const other = d.ingredients.map(({ strength_mg: mg }) =>
        micro ? `${mg} mg` : `${Math.round((mg ?? 0) * 1e6) / 1e3} mcg`,
      );
      d.clearStrength = `${d.strength} (${other.join(' + ')})`;
    }
  }
}

/** Adds what tells brands of one name apart: strength, form, company, then substances. */
function longerNames(b: Draft): string[] {
  const base = b.brand_name;
  const add = (name: string, extra: string | null, wrap = false): string =>
    extra === null || brandKey(name).includes(brandKey(extra))
      ? name
      : `${name} ${wrap ? `(${extra})` : extra}`;
  // "Dolo 650" already says its strength.
  const numbers = (t: string): string[] => t.match(/\d+(\.\d+)?/g) ?? [];
  const said = numbers(b.strength ?? '').every((n) => numbers(base).includes(n));
  const strength = said && !b.clearStrength ? base : add(base, b.clearStrength ?? b.strength);
  const form = add(strength, b.dosage_form, true);
  const company = add(form, b.manufacturer, true);
  // One company may list a brand with two compositions. Both stay, and say what is in them.
  return [strength, form, company, `${company} (${b.generic_salt})`];
}

/**
 * The brand's full name repeats the strengths of its generic. Where both can be read, they must
 * agree: one of the two is a mistake in the list, and nobody can say which.
 */
function sameStrengths(brandName: string, onPack: string, g: Generic): boolean {
  if (!brandName.toLowerCase().startsWith(onPack.toLowerCase())) return true;
  const said = strengthsIn(brandName.slice(onPack.length), LIQUID.test(g.form ?? '')).map(
    (s) => s.mg,
  );
  const known = g.ingredients.map((i) => i.strength_mg);
  if (said.length === 0 || said.includes(null) || known.includes(null)) return true;
  const sorted = (list: (number | null)[]): string =>
    list
      .map((n) => Number((n ?? 0).toPrecision(6)))
      .sort((a, b) => a - b)
      .join();
  return sorted(said) === sorted(known);
}

const sameMedicine = (a: Draft, b: Draft): boolean =>
  a.generic_salt === b.generic_salt &&
  a.strength === b.strength &&
  a.dosage_form === b.dosage_form &&
  brandKey(a.manufacturer ?? '') === brandKey(b.manufacturer ?? '');

function groupBy(list: readonly Draft[], name: (d: Draft) => string): Draft[][] {
  const map = new Map<string, Draft[]>();
  for (const d of list) {
    const key = brandKey(name(d));
    const mine = map.get(key);
    if (mine) mine.push(d);
    else map.set(key, [d]);
  }
  return [...map.values()];
}

/** Every brand gets a name of its own. A name used once stays as it is on the pack. */
function nameApart(drafts: Draft[], leave: (d: Draft, reason: string) => void): CdciBrand[] {
  const done: CdciBrand[] = [];
  const used = new Set<string>();
  const finish = (d: Draft, name: string): void => {
    used.add(brandKey(name));
    done.push({
      brand_name: name,
      product_name: name === d.brand_name ? null : d.brand_name,
      cdci_code: d.cdci_code,
      generic_salt: d.generic_salt,
      strength: d.strength,
      dosage_form: d.dosage_form,
      manufacturer: d.manufacturer,
      ingredients: d.ingredients,
    });
  };
  const steps = [
    (d: Draft) => d.brand_name,
    ...[0, 1, 2, 3].map((i) => (d: Draft) => longerNames(d)[i] ?? d.brand_name),
  ];
  markLookAlikes(drafts);
  let rest = drafts;
  for (const name of steps) {
    const next: Draft[] = [];
    for (const mine of groupBy(rest, name)) {
      const [only] = mine;
      if (mine.length === 1 && only && !used.has(brandKey(name(only)))) finish(only, name(only));
      else next.push(...mine);
    }
    rest = next;
  }
  const full = steps[4] ?? ((d: Draft) => d.brand_name);
  for (const mine of groupBy(rest, full)) {
    mine.sort((a, b) => a.cdci_code.localeCompare(b.cdci_code, 'en', { numeric: true }));
    const [first] = mine;
    // The same medicine listed more than once: one entry is enough.
    const same =
      first !== undefined &&
      !used.has(brandKey(full(first))) &&
      mine.every((d) => sameMedicine(d, first));
    if (same) finish(first, full(first));
    for (const d of same ? mine.slice(1) : mine) {
      leave(d, same ? 'listed more than once' : 'another brand has the same name');
    }
  }
  return done;
}

export interface CdciInput {
  name: string;
  text: string;
}

/** Which of the package's files a file is, by its name. null = not one we read. */
export function cdciFileOf(fileName: string): CdciFile | null {
  if (IGNORED_FILES.test(fileName) || !/\.(txt|tsv)$/i.test(fileName)) return null;
  // "ProductName" and "DrugForm" before "Brand" and "Generic": no file name holds two of these.
  const kinds = (Object.keys(CDCI_FILES) as CdciFile[]).filter((k) =>
    CDCI_FILES[k].file.test(fileName),
  );
  return kinds.length === 1 ? (kinds[0] ?? null) : null;
}

/** Reads the whole package. Throws CdciFormatError when a file or a heading is missing. */
export function readCdci(files: readonly CdciInput[]): CdciResult {
  const tables = new Map<CdciFile, Line[]>();
  for (const f of files) {
    const kind = cdciFileOf(f.name);
    if (kind === null) continue;
    if (tables.has(kind)) {
      throw new CdciFormatError(`Two files look like the ${CDCI_FILES[kind].label}.`);
    }
    tables.set(kind, readTable(kind, f.text));
  }
  const missing = (Object.keys(CDCI_FILES) as CdciFile[]).filter((k) => !tables.has(k));
  if (missing.length > 0) {
    throw new CdciFormatError(
      `Missing: ${missing.map((k) => CDCI_FILES[k].label).join(', ')}. Choose all the text files of the package.`,
    );
  }
  const table = (k: CdciFile): Line[] => tables.get(k) ?? [];

  const generics = readGenerics(table('generic'), names(table('substance')), names(table('form')));
  const products = names(table('product'));
  const suppliers = names(table('supplier'));

  const leftOut: LeftOut[] = [];
  const drafts: Draft[] = [];
  const codes = new Set<string>();
  const leave = (line: number, name: string, reason: string): void => {
    leftOut.push({ file: CDCI_FILES.brand.label, line, name, reason });
  };
  for (const l of table('brand')) {
    const { id, name, generic, product, supplier } = l.cells;
    if (!id || !name) {
      leave(l.line, name ?? '', 'the line has missing or extra columns');
      continue;
    }
    if (codes.has(id)) {
      leave(l.line, name, 'its code is used twice');
      continue;
    }
    codes.add(id);
    const g = generics.get(generic ?? '');
    if (g === undefined) {
      leave(l.line, name, 'its generic is not in the Generic Master');
      continue;
    }
    if (typeof g === 'string') {
      leave(l.line, name, g);
      continue;
    }
    const onPack = products.get(product ?? '');
    if (!onPack || brandKey(onPack) === '') {
      leave(l.line, name, 'its product name is missing or not in Latin letters');
      continue;
    }
    if (!sameStrengths(name, onPack, g)) {
      leave(l.line, name, 'its name and its generic give different strengths');
      continue;
    }
    const manufacturer = (supplier && suppliers.get(supplier)) || null;
    if (onPack.length > 120 || (manufacturer ?? '').length > 150 || (g.form ?? '').length > 150) {
      leave(l.line, name, 'a name on this line is too long');
      continue;
    }
    drafts.push({
      line: l.line,
      brand_name: onPack,
      product_name: null,
      cdci_code: id,
      generic_salt: g.generic_salt,
      strength: g.strength,
      dosage_form: g.form,
      manufacturer,
      ingredients: g.ingredients,
    });
  }
  const brands = nameApart(drafts, (d, reason) => leave(d.line, d.brand_name, reason));
  leftOut.sort((a, b) => a.line - b.line);
  return { brands, leftOut };
}
