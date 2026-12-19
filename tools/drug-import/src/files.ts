import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { DrugMasterData } from './load';
import { parseAllergyGroups, parseBrands, parseSalts } from './parse';

/** The committed synthetic sample files (tools/drug-import/sample). */
export const SAMPLE_FILES = {
  salts: fileURLToPath(new URL('../sample/salts.sample.csv', import.meta.url)),
  allergyGroups: fileURLToPath(new URL('../sample/allergy_groups.sample.csv', import.meta.url)),
  brands: fileURLToPath(new URL('../sample/brands.sample.csv', import.meta.url)),
} as const;

export interface DrugMasterFiles {
  salts: string;
  allergyGroups: string;
  brands: string;
}

/** Reads and validates the three files. Throws ImportError listing every bad line. */
export async function readDrugMaster(
  files: DrugMasterFiles = SAMPLE_FILES,
  sample = files === SAMPLE_FILES,
): Promise<DrugMasterData> {
  const [s, a, b] = await Promise.all([
    readFile(files.salts, 'utf8'),
    readFile(files.allergyGroups, 'utf8'),
    readFile(files.brands, 'utf8'),
  ]);
  const salts = parseSalts(s);
  return {
    salts,
    allergyGroups: parseAllergyGroups(a),
    brands: parseBrands(b, new Set(salts.map((x) => x.name))),
    saltSource: sample ? 'sample' : 'cdci',
    allergySource: sample ? 'sample' : 'curated',
  };
}
