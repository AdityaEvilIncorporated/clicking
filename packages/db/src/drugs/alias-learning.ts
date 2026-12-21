// Doctor edit alias learning (T-042, docs/05 §2): extracts confirmed brand-selection corrections
// from approved Rx `edit_diff` arrays and upserts normalized, zero-PII aliases into `alias_phonetics`.
//
// Schema note: `alias_phonetics` (migrations 0002/0003/0005) currently has columns
// (id, drug_id, alias, dmetaphone, alias_key, created_at) with `dmetaphone = app.drug_phonetic(alias)`
// CHECK and super-admin write policy. Brand resolution here is strictly clinic-scoped (global rows +
// the caller's own custom brands, never another clinic's). Live app-role writes require a future
// migration adding `clinic_id` + `clinic_isolation` policy on `alias_phonetics`.
import type { EditDiff } from '@clinic-os/schemas';
import { sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { NOISE_WORDS, normalizeDrugQuery } from './normalize';

const BRAND_PATH_RE = /^\/medications\/(\d+)\/brand$/;
const ALLOWED_ALIAS_CHARS_RE = /^[a-z0-9 .\-+]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Tokens that suggest pasted patient metadata, contact info, or free-text notes rather than a brand. */
const PII_MARKER_WORDS: ReadonlySet<string> = new Set([
  'mr',
  'mrs',
  'ms',
  'miss',
  'dr',
  'shri',
  'smt',
  'kumari',
  'patient',
  'pt',
  'name',
  'phone',
  'mobile',
  'mob',
  'tel',
  'email',
  'address',
  'dob',
  'age',
  'yr',
  'yrs',
  'year',
  'years',
  'uhid',
  'mrn',
  'opd',
  'ipd',
  'reg',
  'http',
  'https',
  'www',
]);

const MIN_ALIAS_KEY_LENGTH = 3;
const MAX_ALIAS_KEY_LENGTH = 48;
const MAX_ALIAS_TOKENS = 4;
const MAX_TOTAL_DIGITS = 6;
const MAX_CONTIGUOUS_DIGITS = 4;
const DEFAULT_MAX_CANDIDATES = 20;

export interface BrandAliasCandidate {
  /** Normalized alias text written to `alias_phonetics.alias` (lower case, single spaces, zero PII). */
  alias: string;
  /** Matcher key matching `app.drug_key(alias)` with dosage-form noise words removed. */
  aliasKey: string;
  /** Doctor-confirmed brand name as written in the approved Rx. */
  targetBrand: string;
  /** Matcher key for looking up the confirmed brand in `drugs_master.brand_key`. */
  targetBrandKey: string;
  /** Index into `medications` from the JSON Pointer path. */
  medicationIndex: number;
}

export type AliasSkipReason = 'brand_not_found' | 'alias_is_existing_brand' | 'empty_phonetic';

export interface LearnAliasesInput {
  /** Approved prescription `edit_diff` array (JSON Pointer ops). */
  editDiff: EditDiff | null | undefined;
  /** Optional explicit clinic UUID for scoping `drugs_master` lookups. Defaults to `app.current_clinic_id()`. */
  clinicId?: string | null;
  /** Upper bound on candidates processed from one prescription. */
  maxCandidates?: number;
}

export interface LearnAliasesResult {
  candidates: BrandAliasCandidate[];
  upserted: { drugId: string; alias: string; aliasKey: string }[];
  skipped: { alias: string; targetBrand: string; reason: AliasSkipReason }[];
}

function stripDigits(key: string): string {
  return key.replace(/\d+/g, '');
}

/**
 * Normalizes a raw brand string into a clean lower-case alias text while stripping dosage-form
 * noise tokens (`tab`, `tablet`, `mg`, `ml`, ...). Preserves spaces/hyphens for readability.
 */
export function normalizeAliasText(raw: string): string {
  const tokens = raw
    .trim()
    .toLowerCase()
    .replace(/(\d)(mg|mcg|ml|gm)\b/g, '$1 $2')
    .split(/\s+/)
    .map((t) => t.replace(/^[.,;:]+|[.,;:]+$/g, ''))
    .filter((t) => t !== '' && !NOISE_WORDS.has(t));
  return tokens.join(' ').replace(/\s+/g, ' ').trim();
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Deterministic zero-PII guard for learned brand aliases. Rejects phone numbers, emails, URLs,
 * MRN/UHID-like digit runs, honorifics, multi-word sentences, control characters, and overly short
 * keys that would cause false phonetic matches.
 */
export function isSafeAliasText(text: string): boolean {
  if (hasControlChar(text)) return false;
  const normalized = normalizeAliasText(text);
  if (normalized === '' || !ALLOWED_ALIAS_CHARS_RE.test(normalized)) return false;
  const tokens = normalized.split(' ').filter(Boolean);
  if (tokens.length === 0 || tokens.length > MAX_ALIAS_TOKENS) return false;
  if (tokens.some((t) => PII_MARKER_WORDS.has(t.replace(/[^a-z0-9]/g, '')))) return false;
  const digitRuns = normalized.match(/\d+/g) ?? [];
  if (digitRuns.some((run) => run.length > MAX_CONTIGUOUS_DIGITS)) return false;
  const totalDigits = digitRuns.reduce((sum, run) => sum + run.length, 0);
  if (totalDigits > MAX_TOTAL_DIGITS) return false;
  const { key } = normalizeDrugQuery(normalized);
  if (key.length < MIN_ALIAS_KEY_LENGTH || key.length > MAX_ALIAS_KEY_LENGTH) return false;
  // Must contain at least two letters so purely numeric tokens can never become aliases.
  const letterCount = (key.match(/[a-z]/g) ?? []).length;
  return letterCount >= 2;
}

/**
 * Pure extractor: pulls confirmed brand-selection corrections from an approved Rx `edit_diff`.
 *
 * Skips:
 * - non-`replace` ops or paths outside `/medications/<index>/brand`
 * - non-string or PII-like/noisy `before` or `after` values
 * - formatting-only edits (`aliasKey === targetBrandKey`)
 * - strength-only edits (same letters, different digits — e.g. `"Dolo 500"` → `"Dolo 650"`)
 * - duplicate `(aliasKey, targetBrandKey)` pairs
 */
export function extractBrandAliasCandidates(
  editDiff: EditDiff | null | undefined,
  options: { maxCandidates?: number } = {},
): BrandAliasCandidate[] {
  if (!Array.isArray(editDiff) || editDiff.length === 0) return [];
  const max = options.maxCandidates ?? DEFAULT_MAX_CANDIDATES;
  if (!Number.isInteger(max) || max <= 0) return [];

  const seen = new Set<string>();
  const out: BrandAliasCandidate[] = [];

  for (const entry of editDiff) {
    if (out.length >= max) break;
    if (entry.op !== 'replace') continue;
    const match = BRAND_PATH_RE.exec(entry.path);
    if (!match) continue;
    if (typeof entry.before !== 'string' || typeof entry.after !== 'string') continue;

    if (!isSafeAliasText(entry.before)) continue;
    const targetBrand = entry.after.trim().replace(/\s+/g, ' ');
    if (targetBrand === '' || targetBrand.length > 120) continue;

    const alias = normalizeAliasText(entry.before);
    const aliasQuery = normalizeDrugQuery(alias);
    const targetQuery = normalizeDrugQuery(targetBrand);
    if (aliasQuery.key === '' || targetQuery.key === '') continue;

    // Formatting-only change ("Tab Dolo 650" → "Dolo 650").
    if (aliasQuery.key === targetQuery.key) continue;

    // Strength-only change ("Dolo 500" → "Dolo 650"): never alias one strength to another.
    const aliasBase = stripDigits(aliasQuery.key);
    const targetBase = stripDigits(targetQuery.key);
    if (aliasBase !== '' && aliasBase === targetBase) continue;

    const dedupeKey = `${aliasQuery.key}::${targetQuery.key}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    out.push({
      alias,
      aliasKey: aliasQuery.key,
      targetBrand,
      targetBrandKey: targetQuery.key,
      medicationIndex: Number(match[1]),
    });
  }

  return out;
}

/**
 * Extracts safe brand-correction aliases from an approved prescription `edit_diff`, resolves each
 * target brand inside the current clinic's visible drug master (global + own custom brands only),
 * refuses to hijack another existing brand name, and idempotently upserts into `alias_phonetics`
 * using Postgres `app.drug_phonetic(alias)` so the DB CHECK constraint always holds.
 */
export async function learnAliasesFromEditDiff(
  tx: Tx,
  input: LearnAliasesInput,
): Promise<LearnAliasesResult> {
  const clinicId = input.clinicId ?? null;
  if (clinicId !== null && !UUID_RE.test(clinicId)) {
    throw new TypeError('clinicId must be a valid UUID');
  }

  const candidates = extractBrandAliasCandidates(input.editDiff, {
    ...(input.maxCandidates !== undefined ? { maxCandidates: input.maxCandidates } : {}),
  });
  const upserted: LearnAliasesResult['upserted'] = [];
  const skipped: LearnAliasesResult['skipped'] = [];

  for (const candidate of candidates) {
    const drugRows = (await tx.execute<{ id: string } & Record<string, unknown>>(sql`
      SELECT id
        FROM drugs_master
       WHERE (clinic_id IS NULL OR clinic_id = coalesce(${clinicId}::uuid, app.current_clinic_id()))
         AND brand_key = ${candidate.targetBrandKey}
       ORDER BY (clinic_id IS NULL) ASC
       LIMIT 1
    `)) as unknown as { id: string }[];
    const drug = drugRows[0];
    if (!drug) {
      skipped.push({
        alias: candidate.alias,
        targetBrand: candidate.targetBrand,
        reason: 'brand_not_found',
      });
      continue;
    }

    // Refuse to register another real brand's key as an alias (e.g., clinical swap Crocin → Dolo).
    const collisionRows = (await tx.execute<{ id: string } & Record<string, unknown>>(sql`
      SELECT id
        FROM drugs_master
       WHERE (clinic_id IS NULL OR clinic_id = coalesce(${clinicId}::uuid, app.current_clinic_id()))
         AND brand_key = ${candidate.aliasKey}
         AND id <> ${drug.id}::uuid
       LIMIT 1
    `)) as unknown as { id: string }[];
    if (collisionRows.length > 0) {
      skipped.push({
        alias: candidate.alias,
        targetBrand: candidate.targetBrand,
        reason: 'alias_is_existing_brand',
      });
      continue;
    }

    const inserted = (await tx.execute<
      { drug_id: string; alias: string; alias_key: string } & Record<string, unknown>
    >(sql`
      INSERT INTO alias_phonetics (drug_id, alias, dmetaphone)
      SELECT ${drug.id}::uuid, ${candidate.alias}, app.drug_phonetic(${candidate.alias})
       WHERE app.drug_phonetic(${candidate.alias}) <> ''
      ON CONFLICT (drug_id, alias) DO UPDATE
        SET dmetaphone = excluded.dmetaphone
      RETURNING drug_id, alias, alias_key
    `)) as unknown as { drug_id: string; alias: string; alias_key: string }[];

    const row = inserted[0];
    if (!row) {
      skipped.push({
        alias: candidate.alias,
        targetBrand: candidate.targetBrand,
        reason: 'empty_phonetic',
      });
      continue;
    }
    upserted.push({
      drugId: row.drug_id,
      alias: row.alias,
      aliasKey: row.alias_key,
    });
  }

  return { candidates, upserted, skipped };
}
