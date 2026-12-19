// Drug master queries (T-008): the 4-stage matcher, "Add custom brand to my clinic", formulary
// use tracking, and loading the curated safety rule tables. Every function takes a transaction
// opened by withClinic(), so RLS decides what each clinic sees.
import type { SafetyMed, SafetyRules, Schedule } from '@clinic-os/safety';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../client';
import { DRUG_SCHEDULES, type DrugIngredient } from '../schema';
import { normalizeDrugQuery, numbersIn } from './normalize';
import {
  bandFor,
  isRelevant,
  scoreCandidate,
  stagesFor,
  strengthMatch,
  type CandidateSignals,
  type MatchBand,
  type MatchStage,
} from './score';

/** The drug fields the Rx screen and the safety checks need. */
export interface DrugRow {
  id: string;
  clinic_id: string | null;
  brand_name: string;
  generic_salt: string;
  strength: string | null;
  dosage_form: string | null;
  schedule: (typeof DRUG_SCHEDULES)[number] | null;
  source: string;
  ingredients: DrugIngredient[];
  drug_classes: string[];
}

export interface DrugMatch {
  drug: DrugRow;
  score: number;
  band: MatchBand;
  stages: MatchStage[];
}

interface CandidateRow extends DrugRow, Record<string, unknown> {
  trgm: number;
  exact: boolean;
  phonetic: boolean;
  use_count: number;
  max_use: number;
  in_formulary: boolean;
}

const DRUG_COLUMNS = sql.raw(
  'd.id, d.clinic_id, d.brand_name, d.generic_salt, d.strength, d.dosage_form, d.schedule, d.source, d.ingredients, d.drug_classes',
);

/**
 * Matches a spoken or typed drug name (docs/05 §2):
 *  1. the doctor's own formulary (a prior that boosts their usual brands),
 *  2. exact brand or alias key (also ignoring digits: "dholo 650" = alias "dholo" + 650; the
 *     strength must still agree for GREEN), 3. pg_trgm similarity, 4. Double Metaphone.
 * Candidates are ranked by the composite score; ties go to the brand name, then the id, so the
 * result is deterministic. Returns at most `limit` matches (default 3), best first.
 */
export async function matchDrug(
  tx: Tx,
  input: { text: string; doctorId?: string | null; limit?: number },
): Promise<DrugMatch[]> {
  const q = normalizeDrugQuery(input.text);
  if (q.key === '') return [];
  const limit = input.limit ?? 3;
  const doctorId = input.doctorId ?? null;
  const rows = (await tx.execute<CandidateRow>(sql`
    WITH q AS (
      SELECT ${q.key}::text AS key,
             nullif(regexp_replace(${q.key}::text, '[0-9]+', '', 'g'), '') AS base,
             app.drug_phonetic(${q.key}::text) AS ph
    ),
    form AS (
      SELECT f.drug_id, f.use_count
        FROM doctor_formulary f
       WHERE f.clinic_id = app.current_clinic_id() AND f.doctor_id = ${doctorId}::uuid
    ),
    al AS (
      SELECT a.drug_id,
             max(similarity(a.alias_key, q.key)) AS sim,
             bool_or(a.alias_key IN (q.key, q.base)) AS exact,
             bool_or(q.ph <> '' AND a.dmetaphone = q.ph) AS phon
        FROM alias_phonetics a CROSS JOIN q
       WHERE a.alias_key IN (q.key, q.base) OR a.alias_key % q.key OR (q.ph <> '' AND a.dmetaphone = q.ph)
       GROUP BY a.drug_id
    ),
    cand AS (
      SELECT d.id FROM drugs_master d CROSS JOIN q
       WHERE d.brand_key = q.key OR d.brand_key % q.key OR (q.ph <> '' AND d.brand_phonetic = q.ph)
          OR regexp_replace(d.brand_key, '[0-9]+', '', 'g') = q.base
      UNION SELECT drug_id FROM al
      UNION SELECT drug_id FROM form
    )
    SELECT ${DRUG_COLUMNS},
           greatest(similarity(d.brand_key, q.key), coalesce(al.sim, 0))::float8 AS trgm,
           (d.brand_key = q.key OR regexp_replace(d.brand_key, '[0-9]+', '', 'g') = q.base
            OR coalesce(al.exact, false)) AS exact,
           ((q.ph <> '' AND d.brand_phonetic = q.ph) OR coalesce(al.phon, false)) AS phonetic,
           coalesce(form.use_count, 0) AS use_count,
           coalesce((SELECT max(use_count) FROM form), 0) AS max_use,
           (form.drug_id IS NOT NULL) AS in_formulary
      FROM cand
      JOIN drugs_master d ON d.id = cand.id
      CROSS JOIN q
      LEFT JOIN al ON al.drug_id = d.id
      LEFT JOIN form ON form.drug_id = d.id
  `)) as unknown as CandidateRow[];

  const matches: DrugMatch[] = [];
  for (const r of rows) {
    const numbers = [
      ...numbersIn(r.brand_name),
      ...numbersIn(r.strength),
      ...r.ingredients.flatMap((i) => (i.strength_mg === null ? [] : [i.strength_mg])),
    ];
    const signals: CandidateSignals = {
      trgm: Number(r.trgm),
      exact: r.exact,
      phonetic: r.phonetic,
      prior: r.max_use > 0 ? r.use_count / r.max_use : 0,
      inFormulary: r.in_formulary,
      strengthMatch: strengthMatch(q.strength, numbers, numbersIn(r.brand_name).length > 0),
    };
    if (!isRelevant(signals)) continue;
    const score = scoreCandidate(signals);
    matches.push({
      drug: toDrugRow(r),
      score,
      band: bandFor(score, signals),
      stages: stagesFor(signals),
    });
  }
  matches.sort(
    (a, b) =>
      b.score - a.score ||
      a.drug.brand_name.localeCompare(b.drug.brand_name, 'en') ||
      a.drug.id.localeCompare(b.drug.id, 'en'),
  );
  return matches.slice(0, limit);
}

function toDrugRow(r: DrugRow): DrugRow {
  return {
    id: r.id,
    clinic_id: r.clinic_id,
    brand_name: r.brand_name,
    generic_salt: r.generic_salt,
    strength: r.strength,
    dosage_form: r.dosage_form,
    schedule: r.schedule,
    source: r.source,
    ingredients: r.ingredients,
    drug_classes: r.drug_classes,
  };
}

// ───────────── Add custom brand to my clinic ─────────────

const saltName = z
  .string()
  .transform((s) => s.trim().replace(/\s+/g, ' ').toLowerCase())
  .pipe(z.string().min(1).max(120));

export const CustomBrandInputSchema = z.strictObject({
  brand_name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((s) => /[a-z0-9]/i.test(s), 'brand_name needs a letter or digit'),
  ingredients: z
    .array(
      z.strictObject({ salt: saltName, strength_mg: z.number().positive().finite().nullable() }),
    )
    .min(1)
    .max(8),
  dosage_form: z.string().trim().min(1).max(60).nullable().default(null),
  /** OTC = not scheduled (stored as NULL). */
  schedule: z.enum(['OTC', ...DRUG_SCHEDULES]).default('H'),
  drug_classes: z.array(saltName).max(16).default([]),
  manufacturer: z.string().trim().min(1).max(120).nullable().default(null),
});
export type CustomBrandInput = z.input<typeof CustomBrandInputSchema>;

/** Roles that may add a clinic brand. */
export const CUSTOM_BRAND_ROLES = ['owner', 'doctor'] as const;

export class CustomBrandError extends Error {
  constructor(
    readonly reason: 'forbidden' | 'exists',
    message: string,
  ) {
    super(message);
    this.name = 'CustomBrandError';
  }
}

const formatMg = (n: number): string => `${String(n)} mg`;

/**
 * "Add custom brand to my clinic" (docs/05 §4): a niche local brand missing from the master
 * becomes a `custom` row for the current clinic only, so it never blocks a live consultation.
 * Drug classes are the union of the ones given and those the salt master lists for each salt,
 * so the allergy check still works on the new brand. Optionally seeds the doctor's formulary.
 * Throws CustomBrandError('forbidden') unless the caller is a clinic owner or doctor, and
 * ('exists') if the clinic already has a brand with the same key.
 */
export async function addCustomBrand(
  tx: Tx,
  raw: CustomBrandInput,
  options: { addToFormularyOf?: string } = {},
): Promise<DrugRow> {
  const input = CustomBrandInputSchema.parse(raw);
  const roleRows = (await tx.execute<{ role: string | null } & Record<string, unknown>>(
    sql`SELECT app.current_clinic_role() AS role`,
  )) as unknown as { role: string | null }[];
  const role = roleRows[0]?.role ?? null;
  if (role === null || !(CUSTOM_BRAND_ROLES as readonly string[]).includes(role)) {
    throw new CustomBrandError('forbidden', 'only a clinic owner or doctor can add a brand');
  }
  const ingredients: DrugIngredient[] = input.ingredients;
  // Drizzle's sql`` expands a JS array into a parameter LIST, so arrays travel as JSON text (L-029).
  const salts = ingredients.map((i) => i.salt);
  const strength = ingredients.every((i) => i.strength_mg === null)
    ? null
    : ingredients.map((i) => (i.strength_mg === null ? '?' : formatMg(i.strength_mg))).join(' + ');
  const schedule = input.schedule === 'OTC' ? null : input.schedule;
  const inserted = (await tx.execute<DrugRow & Record<string, unknown>>(sql`
    INSERT INTO drugs_master AS d
      (clinic_id, brand_name, generic_salt, strength, dosage_form, manufacturer, schedule, source,
       ingredients, drug_classes)
    SELECT app.current_clinic_id(), ${input.brand_name}, ${salts.join(' + ')}, ${strength},
           ${input.dosage_form}, ${input.manufacturer}, ${schedule}, 'custom',
           ${JSON.stringify(ingredients)}::text::jsonb,
           ARRAY(
             SELECT DISTINCT c FROM (
               SELECT jsonb_array_elements_text(${JSON.stringify(input.drug_classes)}::text::jsonb) AS c
               UNION ALL
               SELECT unnest(s.drug_classes) FROM salts s
                WHERE s.name IN (SELECT jsonb_array_elements_text(${JSON.stringify(salts)}::text::jsonb))
             ) x ORDER BY c
           )
    ON CONFLICT (clinic_id, brand_key) DO NOTHING
    RETURNING ${DRUG_COLUMNS}
  `)) as unknown as DrugRow[];
  const drug = inserted[0];
  if (drug === undefined) {
    throw new CustomBrandError('exists', 'this clinic already has a brand with that name');
  }
  if (options.addToFormularyOf !== undefined) {
    await recordFormularyUse(tx, { doctorId: options.addToFormularyOf, drugId: drug.id, by: 0 });
  }
  return toDrugRow(drug);
}

// ───────────── Doctor formulary ─────────────

/**
 * Adds the drug to the doctor's formulary in the current clinic, or bumps its use count (call it
 * when a prescription with the drug is approved). `by: 0` only makes sure the row exists.
 */
export async function recordFormularyUse(
  tx: Tx,
  input: { doctorId: string; drugId: string; by?: number },
): Promise<void> {
  const by = input.by ?? 1;
  if (!Number.isInteger(by) || by < 0) throw new RangeError('by must be a whole number ≥ 0');
  await tx.execute(sql`
    INSERT INTO doctor_formulary (clinic_id, doctor_id, drug_id, use_count, last_used_at)
    VALUES (app.current_clinic_id(), ${input.doctorId}::uuid, ${input.drugId}::uuid, ${by},
            CASE WHEN ${by} > 0 THEN now() END)
    ON CONFLICT (clinic_id, doctor_id, drug_id) DO UPDATE
      SET use_count = doctor_formulary.use_count + excluded.use_count,
          last_used_at = coalesce(excluded.last_used_at, doctor_formulary.last_used_at)
  `);
}

// ───────────── Safety inputs ─────────────

/** Reads the curated max-dose and allergy tables into the shape @clinic-os/safety expects. */
export async function loadSafetyRules(tx: Tx): Promise<SafetyRules> {
  const limits = (await tx.execute<
    { name: string; max_daily_mg: string } & Record<string, unknown>
  >(
    sql`SELECT name, max_daily_mg FROM salts WHERE max_daily_mg IS NOT NULL ORDER BY name`,
  )) as unknown as { name: string; max_daily_mg: string }[];
  const groups = (await tx.execute<
    { allergen: string; covers: string[] } & Record<string, unknown>
  >(sql`SELECT allergen, covers FROM allergy_groups ORDER BY allergen`)) as unknown as {
    allergen: string;
    covers: string[];
  }[];
  return {
    max_daily_mg: Object.fromEntries(limits.map((r) => [r.name, Number(r.max_daily_mg)])),
    allergy_map: Object.fromEntries(groups.map((g) => [g.allergen, g.covers])),
  };
}

/**
 * One Rx row for the safety checks. Salts come from the drug master, never from the LLM (D-007).
 * A row with no structured ingredients falls back to its generic_salt display string with
 * unknown strengths, so allergy and duplicate checks still run but no dose claim is made.
 */
export function toSafetyMed(
  drug: DrugRow,
  dosing: { units_per_admin: number | null; admins_per_day: number | null },
): SafetyMed {
  const salts =
    drug.ingredients.length > 0
      ? drug.ingredients.map((i) => ({ salt: i.salt, strength_mg: i.strength_mg }))
      : drug.generic_salt.split('+').map((s) => ({ salt: s.trim(), strength_mg: null }));
  const schedule: Schedule = drug.schedule ?? 'OTC';
  return {
    brand: drug.brand_name,
    salts,
    schedule,
    drug_classes: drug.drug_classes,
    form: drug.dosage_form,
    units_per_admin: dosing.units_per_admin,
    admins_per_day: dosing.admins_per_day,
  };
}
