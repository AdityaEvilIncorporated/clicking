// Validates the three drug master input files (NRCeS/CDCI-style salts, allergy groups, brand
// CSV). Pure: text in, records out. Every problem is reported with its line number.
import { parseCsv } from './csv';

export type Schedule = 'OTC' | 'H' | 'H1' | 'X';

export interface SaltRecord {
  name: string;
  cdci_code: string | null;
  drug_classes: string[];
  max_daily_mg: number | null;
}

export interface AllergyGroupRecord {
  allergen: string;
  covers: string[];
}

export interface Ingredient {
  salt: string;
  strength_mg: number | null;
}

export interface BrandRecord {
  brand_name: string;
  ingredients: Ingredient[];
  /** Display strength as written: "500 mg + 125 mg", "250 mg/5 ml". Null if none given. */
  strength: string | null;
  dosage_form: string | null;
  schedule: Schedule;
  manufacturer: string | null;
  aliases: string[];
}

export class ImportError extends Error {
  constructor(readonly problems: string[]) {
    super(`drug import failed:\n  ${problems.join('\n  ')}`);
    this.name = 'ImportError';
  }
}

/** Lower case, single spaces. */
export const norm = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();

const list = (s: string, sep: string): string[] => [
  ...new Set(
    s
      .split(sep)
      .map(norm)
      .filter((x) => x !== ''),
  ),
];

const POSITIVE = /^\d+(\.\d+)?$/;

export function parseSalts(text: string): SaltRecord[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const out: SaltRecord[] = [];
  for (const { line, fields } of parseCsv(text, ['salt_name', 'drug_classes', 'max_daily_mg'])) {
    const name = norm(fields.salt_name ?? '');
    const max = fields.max_daily_mg ?? '';
    if (name === '') problems.push(`salts line ${String(line)}: salt_name is empty`);
    else if (seen.has(name)) problems.push(`salts line ${String(line)}: duplicate salt "${name}"`);
    if (max !== '' && (!POSITIVE.test(max) || Number(max) <= 0)) {
      problems.push(`salts line ${String(line)}: max_daily_mg must be a positive number`);
    }
    seen.add(name);
    out.push({
      name,
      cdci_code: (fields.cdci_code ?? '') === '' ? null : (fields.cdci_code ?? null),
      drug_classes: list(fields.drug_classes ?? '', ';'),
      max_daily_mg: max === '' ? null : Number(max),
    });
  }
  if (problems.length > 0) throw new ImportError(problems);
  return out;
}

export function parseAllergyGroups(text: string): AllergyGroupRecord[] {
  const problems: string[] = [];
  const out: AllergyGroupRecord[] = [];
  const seen = new Set<string>();
  for (const { line, fields } of parseCsv(text, ['allergen', 'covers'])) {
    const allergen = norm(fields.allergen ?? '');
    const covers = list(fields.covers ?? '', ';');
    if (allergen === '') problems.push(`allergy line ${String(line)}: allergen is empty`);
    else if (seen.has(allergen))
      problems.push(`allergy line ${String(line)}: duplicate "${allergen}"`);
    if (covers.length === 0) problems.push(`allergy line ${String(line)}: covers is empty`);
    seen.add(allergen);
    out.push({ allergen, covers });
  }
  if (problems.length > 0) throw new ImportError(problems);
  return out;
}

const UNIT_MG: Readonly<Record<string, number>> = { mg: 1, mcg: 0.001, g: 1000, gm: 1000 };
const PART =
  /^([a-z(].*?[a-z0-9)]|[a-z])\s*(?:(\d+(?:\.\d+)?)\s*(mg|mcg|gm|g)(?:\s*\/\s*(\d+(?:\.\d+)?)\s*ml)?)?$/;

/**
 * "Amoxicillin 500 mg + Clavulanic Acid 125 mg" → two ingredients. A liquid's "250 mg/5 ml"
 * becomes 50 mg per ml (units_per_admin is then counted in ml). A salt without a strength gets
 * strength_mg null.
 */
export function parseComposition(
  text: string,
): { ingredients: Ingredient[]; strength: string | null } | string {
  const parts = text.split('+').map(norm);
  const out: Ingredient[] = [];
  const labels: string[] = [];
  for (const p of parts) {
    const m = PART.exec(p);
    if (m === null || (m[1] ?? '').trim() === '') return `cannot read "${p}"`;
    const salt = norm(m[1] ?? '');
    if (m[2] === undefined) {
      out.push({ salt, strength_mg: null });
      labels.push('?');
      continue;
    }
    const mg = Number(m[2]) * (UNIT_MG[m[3] ?? 'mg'] ?? 1);
    const perMl = m[4] === undefined ? 1 : Number(m[4]);
    if (!(mg > 0) || !(perMl > 0)) return `strength must be positive in "${p}"`;
    out.push({ salt, strength_mg: Math.round((mg / perMl) * 1e6) / 1e6 });
    labels.push(`${m[2]} ${m[3] ?? 'mg'}${m[4] === undefined ? '' : `/${m[4]} ml`}`);
  }
  return { ingredients: out, strength: labels.every((l) => l === '?') ? null : labels.join(' + ') };
}

const SCHEDULES: readonly Schedule[] = ['OTC', 'H', 'H1', 'X'];

/** Brand rows. Every salt must exist in the salt master, so the checks never see an unknown salt. */
export function parseBrands(text: string, knownSalts: ReadonlySet<string>): BrandRecord[] {
  const problems: string[] = [];
  const out: BrandRecord[] = [];
  const seen = new Set<string>();
  for (const { line, fields } of parseCsv(text, ['brand_name', 'composition', 'schedule'])) {
    const at = `brands line ${String(line)}`;
    const brand = (fields.brand_name ?? '').trim().replace(/\s+/g, ' ');
    const key = brand.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (key === '') problems.push(`${at}: brand_name is empty`);
    else if (seen.has(key)) problems.push(`${at}: duplicate brand "${brand}"`);
    seen.add(key);
    const schedule = (fields.schedule ?? '').trim().toUpperCase() as Schedule;
    if (!SCHEDULES.includes(schedule)) problems.push(`${at}: schedule must be OTC, H, H1 or X`);
    const composition = parseComposition(fields.composition ?? '');
    if (typeof composition === 'string') {
      problems.push(`${at}: composition ${composition}`);
      continue;
    }
    const { ingredients, strength } = composition;
    for (const i of ingredients) {
      if (!knownSalts.has(i.salt))
        problems.push(`${at}: salt "${i.salt}" is not in the salt master`);
    }
    const optional = (v: string | undefined): string | null =>
      v === undefined || v === '' ? null : v;
    out.push({
      brand_name: brand,
      ingredients,
      strength,
      dosage_form: optional(
        fields.dosage_form === undefined ? undefined : norm(fields.dosage_form),
      ),
      schedule,
      manufacturer: optional(fields.manufacturer),
      aliases: list(fields.aliases ?? '', '|').filter((a) => /[a-z0-9]/.test(a)),
    });
  }
  if (problems.length > 0) throw new ImportError(problems);
  return out;
}
