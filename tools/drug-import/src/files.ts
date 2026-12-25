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

/** Reads and validates the three sample files. Throws ImportError listing every bad line. */
export async function readDrugMaster(): Promise<DrugMasterData> {
  const [s, a, b] = await Promise.all([
    readFile(SAMPLE_FILES.salts, 'utf8'),
    readFile(SAMPLE_FILES.allergyGroups, 'utf8'),
    readFile(SAMPLE_FILES.brands, 'utf8'),
  ]);
  const salts = parseSalts(s);
  return {
    salts,
    allergyGroups: parseAllergyGroups(a),
    brands: parseBrands(b, new Set(salts.map((x) => x.name))),
  };
}
