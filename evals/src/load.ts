import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FormularySchema, GoldCaseSchema, type Formulary, type GoldCase } from './types';

/** evals/ folder, resolved once from this file (L-003). */
export const EVALS_DIR = fileURLToPath(new URL('..', import.meta.url));
export const CASES_DIR = join(EVALS_DIR, 'cases');
export const MOCK_DIR = join(EVALS_DIR, 'mock');

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8')) as unknown;
const jsonFiles = (dir: string): string[] =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => join(dir, f));

/** Loads and schema-checks every gold case; throws with the file name on the first bad one. */
export function loadCases(dir = CASES_DIR): GoldCase[] {
  return jsonFiles(dir).map((file) => {
    const parsed = GoldCaseSchema.safeParse(readJson(file));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(`${basename(file)}: ${issue?.path.join('.')}: ${issue?.message}`);
    }
    if (`${parsed.data.id}.json` !== basename(file)) {
      throw new Error(`${basename(file)}: id ${parsed.data.id} does not match file name`);
    }
    return parsed.data;
  });
}

export function loadFormulary(file = join(EVALS_DIR, 'formulary.json')): Formulary {
  return FormularySchema.parse(readJson(file));
}

/** Recorded outputs for the mock adapter, keyed by case id (raw JSON; the harness validates). */
export function loadMockOutputs(dir = MOCK_DIR): Map<string, unknown> {
  return new Map(jsonFiles(dir).map((file) => [basename(file, '.json'), readJson(file)]));
}
