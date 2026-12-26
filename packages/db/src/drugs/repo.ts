// Drug master queries (T-008): the 4-stage matcher, "Add custom brand to my clinic", formulary
// use tracking, and loading the curated safety rule tables. Every function takes a transaction
// opened by withClinic(), so RLS decides what each clinic sees.
import {
  SALT_WORDS,
  withOneName,
  type SafetyMed,
  type SafetyRules,
  type SameMedicine,
  type Schedule,
  type UncheckedFact,
} from '@clinic-os/safety';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../client';
import { DRUG_SCHEDULES, type DrugIngredient } from '../schema';
import {
  mgIn,
  normalizeDrugQuery,
  numbersIn,
  sumOfStrengths,
  wordsOf,
  writtenStrengths,
} from './normalize';
import {
  bandFor,
  LONGER_NAME_SCORE,
  SUBSTANCE_SCORE,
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
  /** Checks with nothing to work with for this medicine (T-057). Set by matchDrug. */
  unchecked?: UncheckedFact[];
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
  /** The text is this brand's whole name, not only the name without its strength or form. */
  literal: boolean;
  listed: boolean;
  /** Found only because of the number that was said (T-140). */
  offer: 'longer_name' | 'substance' | null;
  unchecked: UncheckedFact[];
}

const DRUG_COLUMNS = sql.raw(
  'd.id, d.clinic_id, d.brand_name, d.generic_salt, d.strength, d.dosage_form, d.schedule, d.source, d.ingredients, d.drug_classes',
);

const ALL_UNCHECKED: readonly UncheckedFact[] = ['allergy', 'dose', 'schedule'];

/**
 * Matches a spoken or typed drug name (docs/05 §2):
 *  1. the doctor's own formulary (a prior that boosts their usual brands),
 *  2. exact brand or alias key (also ignoring digits: "dholo 650" = alias "dholo" + 650; the
 *     strength must still agree for GREEN), 3. pg_trgm similarity, 4. Double Metaphone.
 * app.drug_candidates() finds stages 2 to 4 through indexes. The brand whose whole name was given
 * comes first, then the composite score; ties go to the brand name, then the id, so the result is
 * deterministic. Returns at most `limit` matches (default 3), best first. Only one can be GREEN.
 */
export async function matchDrug(
  tx: Tx,
  input: { text: string; doctorId?: string | null; limit?: number },
): Promise<DrugMatch[]> {
  const q = normalizeDrugQuery(input.text);
  if (q.key === '') return [];
  const limit = input.limit ?? 3;
  const doctorId = input.doctorId ?? null;
  const written = writtenStrengths(q);
  const said = withOneName(wordsOf(input.text));
  const rows = (await tx.execute<CandidateRow>(sql`
    WITH q AS MATERIALIZED (
      SELECT ${q.key}::text AS key, app.drug_key(${input.text}::text) AS full_key,
             nullif(app.drug_phonetic(${q.key}::text), '') AS ph
    ),
    form AS MATERIALIZED (
      SELECT f.drug_id, f.use_count
        FROM doctor_formulary f
       WHERE f.clinic_id = app.current_clinic_id() AND f.doctor_id = ${doctorId}::uuid
    ),
    cand AS MATERIALIZED (
      SELECT c.drug_id, c.sim, c.exact, c.phonetic
        FROM q CROSS JOIN LATERAL app.drug_candidates(q.key, q.full_key) AS c
    ),
    offer AS MATERIALIZED (
      SELECT o.drug_id, o.why FROM q CROSS JOIN LATERAL app.drug_offers(
        regexp_replace(q.key, '[0-9]+', '', 'g'), ${said}::text,
        ${sql.param([...SALT_WORDS])}::text[], ${sql.param(written)}::text[], ${doctorId}::uuid) AS o
       WHERE ${written.length > 0}::boolean
    ),
    ids AS (SELECT drug_id FROM cand UNION SELECT drug_id FROM form UNION SELECT drug_id FROM offer)
    SELECT ${DRUG_COLUMNS}, d.listed, (SELECT min(o.why) FROM offer o WHERE o.drug_id = d.id) AS offer,
           coalesce(cand.sim, similarity(d.brand_key, q.key))::float8 AS trgm,
           coalesce(cand.exact, false) AS exact,
           coalesce(cand.phonetic, d.brand_phonetic = q.ph, false) AS phonetic,
           (d.brand_key IN (q.key, q.full_key)
            OR app.drug_key(d.brand_name || coalesce(d.strength, '')) = q.full_key) AS literal,
           coalesce(form.use_count, 0) AS use_count,
           coalesce((SELECT max(use_count) FROM form), 0) AS max_use,
           (form.drug_id IS NOT NULL) AS in_formulary,
           -- Asked only where it matters: a name that is only similar counts as not checked at all.
           CASE WHEN cand.exact THEN app.drug_unchecked(d.ingredients, d.source) ELSE '{}' END AS unchecked
      FROM ids
      CROSS JOIN q
      -- One index lookup per id: a plain join may read all 100,000 brands through the policy.
      CROSS JOIN LATERAL (SELECT * FROM drugs_master m WHERE m.id = ids.drug_id LIMIT 1) AS d
      LEFT JOIN cand ON cand.drug_id = d.id
      LEFT JOIN form ON form.drug_id = d.id
  `)) as unknown as CandidateRow[];

  const found: { row: CandidateRow; signals: CandidateSignals; match: DrugMatch }[] = [];
  const exactSalts = new Set(rows.filter((r) => r.exact).map(saltKey));
  const longer: DrugMatch[] = [];
  for (const r of rows) {
    const sum = sumOfStrengths(r.strength, r.ingredients.length);
    const numbers = [
      // "1 g" must not find "1 mg", so a number without a unit doesn't count then.
      ...(q.inGrams ? [] : [...numbersIn(r.brand_name), ...numbersIn(r.strength)]),
      ...mgIn(r.brand_name),
      ...mgIn(r.strength),
      ...r.ingredients.flatMap((i) => (i.strength_mg === null ? [] : [i.strength_mg])),
      ...(sum === null ? [] : [sum]),
    ];
    const signals: CandidateSignals = {
      trgm: Number(r.trgm),
      exact: r.exact,
      phonetic: r.phonetic,
      prior: r.max_use > 0 ? r.use_count / r.max_use : 0,
      inFormulary: r.in_formulary,
      strengthMatch: strengthMatch(q.strength, numbers, numbersIn(r.brand_name).length > 0),
    };
    // "Augmentin 625" is sold as "Augmentin DUO 500 mg + 125 mg": the same substances as Augmentin.
    const longerName =
      r.offer === 'longer_name' && !r.exact && sum === q.strength && exactSalts.has(saltKey(r));
    const bySubstance = r.offer === 'substance' && !r.exact;
    if (!isRelevant(signals) && !longerName && !bySubstance) continue;
    const own = scoreCandidate(signals);
    const score = bySubstance ? Math.max(own, SUBSTANCE_SCORE) : own;
    const match: DrugMatch = {
      drug: { ...toDrugRow(r), unchecked: r.unchecked },
      score,
      band: bandFor(own, signals),
      stages: stagesFor(signals),
    };
    if (longerName) longer.push(match);
    found.push({ row: r, signals, match });
  }
  // The said name exists, but not in the said strength: the longer name that has it goes first. Its
  // band stays as it was, so the doctor still picks.
  const exact = found.filter((f) => f.row.exact);
  if (exact.every((f) => f.signals.strengthMatch === 0)) {
    const above = Math.max(LONGER_NAME_SCORE, ...exact.map((f) => f.match.score + 0.01));
    for (const m of longer) m.score = Math.max(m.score, Math.min(1, above));
  }
  // A brand that left the list gives way to a listed one of the same name.
  const kept = found.some((f) => f.row.exact && f.row.listed)
    ? found.filter((f) => f.row.listed || f.row.literal || f.row.in_formulary)
    : found;
  kept.sort(
    (a, b) =>
      Number(b.row.exact && b.row.literal) - Number(a.row.exact && a.row.literal) ||
      b.match.score - a.match.score ||
      Number(b.row.clinic_id !== null) - Number(a.row.clinic_id !== null) ||
      Number(b.row.listed) - Number(a.row.listed) ||
      a.row.brand_name.localeCompare(b.row.brand_name, 'en') ||
      a.row.id.localeCompare(b.row.id, 'en'),
  );

  // "Paracetamol 650" is the substance, also when one company sells it under that very name: the
  // brand was not said (T-140). A clinic's own entry of that name is what the doctor means.
  const onlySubstance = (r: CandidateRow): boolean =>
    r.clinic_id === null &&
    r.ingredients.length === 1 &&
    said !== '' &&
    `${r.ingredients[0]?.salt ?? ''} `.startsWith(`${said} `);
  const auto = onlyGreen(
    kept.filter((f) => f.match.band === 'GREEN' && !onlySubstance(f.row)).map((f) => f.row),
  );
  const sameName = kept.filter((f) => f.row.exact);
  return kept.slice(0, limit).map(({ row, signals, match }) => ({
    ...match,
    band: match.band === 'GREEN' && row !== auto ? 'AMBER' : match.band,
    drug: {
      ...match.drug,
      unchecked: uncheckedFor(
        row,
        signals,
        sameName.map((f) => f.row),
      ),
    },
  }));
}

/**
 * The one brand that may be filled in without asking, or null. When several brands share the name
 * ("Xyz" the tablet and "Xyz" the syrup) it must be named in full; the clinic's own entry wins.
 */
function onlyGreen(greens: readonly CandidateRow[]): CandidateRow | null {
  if (greens.length <= 1) return greens[0] ?? null;
  const literal = greens.filter((r) => r.literal);
  const own = literal.filter((r) => r.clinic_id !== null);
  const best = own.length > 0 ? own : literal;
  return best.length === 1 ? (best[0] ?? null) : null;
}

const saltKey = (r: DrugRow): string =>
  r.ingredients
    .map((i) => i.salt)
    .sort()
    .join('+');

/**
 * The master's own gaps, plus what a doubtful match can't settle: if the text is only similar to
 * this brand, the checks ran on a guess, so none of them counts as done for what was written.
 */
function uncheckedFor(
  row: CandidateRow,
  signals: CandidateSignals,
  sameName: readonly CandidateRow[],
): UncheckedFact[] {
  if (!row.exact) return [...ALL_UNCHECKED];
  const out = new Set(row.unchecked);
  const others = row.literal ? [] : sameName.filter((r) => r !== row);
  if (others.some((r) => saltKey(r) !== saltKey(row))) return [...ALL_UNCHECKED];
  if (others.length > 0 || signals.strengthMatch === 0) out.add('dose');
  return ALL_UNCHECKED.filter((f) => out.has(f));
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

/** Stored in `drugs_master.generic_salt` when a clinic adds a brand without a salt (D-057). */
export const UNKNOWN_SALT = 'Not checked';

/** The salt for a prescription, or null: "Not checked" is no salt and must never be printed as one. */
export function knownSalt(genericSalt: string): string | null {
  return genericSalt.trim().toLowerCase() === UNKNOWN_SALT.toLowerCase() ? null : genericSalt;
}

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
  /** Optional since D-057: an empty list marks the medicine as "Not checked". */
  ingredients: z
    .array(
      z.strictObject({ salt: saltName, strength_mg: z.number().positive().finite().nullable() }),
    )
    .max(8)
    .default([]),
  /** Optional display strength preserved when no per-salt strength_mg is supplied. */
  strength: z.string().trim().min(1).max(120).nullable().optional(),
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
  const genericSalt = salts.length > 0 ? salts.join(' + ') : UNKNOWN_SALT;
  const computedStrength =
    ingredients.length === 0 || ingredients.every((i) => i.strength_mg === null)
      ? null
      : ingredients
          .map((i) => (i.strength_mg === null ? '?' : formatMg(i.strength_mg)))
          .join(' + ');
  const strength = computedStrength ?? input.strength ?? null;
  const schedule = input.schedule === 'OTC' ? null : input.schedule;
  const inserted = (await tx.execute<DrugRow & Record<string, unknown>>(sql`
    INSERT INTO drugs_master AS d
      (clinic_id, brand_name, generic_salt, strength, dosage_form, manufacturer, schedule, source,
       ingredients, drug_classes)
    SELECT app.current_clinic_id(), ${input.brand_name}, ${genericSalt}, ${strength},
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

interface SaltFacts extends Record<string, unknown> {
  name: string;
  max_daily_mg: string | null;
  drug_classes: string[];
  same_as: string | null;
  same_strength: boolean | null;
  in_group: boolean;
}

/** The substances signed as one medicine, each with the allergy groups of its whole group. */
function sameMedicineOf(salts: readonly SaltFacts[]): Record<string, SameMedicine> {
  const inGroup = salts.filter((s) => s.in_group);
  const mainOf = (s: SaltFacts): string => s.same_as ?? s.name;
  return Object.fromEntries(
    inGroup.map((s) => [
      s.name,
      {
        main: mainOf(s),
        strengths_added: s.same_as === null || s.same_strength === true,
        drug_classes: [
          ...new Set(inGroup.filter((x) => mainOf(x) === mainOf(s)).flatMap((x) => x.drug_classes)),
        ],
      },
    ]),
  );
}

/** Reads the curated safety tables into the shape @clinic-os/safety expects. */
export async function loadSafetyRules(tx: Tx): Promise<SafetyRules> {
  const salts = (await tx.execute<SaltFacts>(sql`
    SELECT * FROM (
      SELECT name, max_daily_mg, drug_classes, same_as, same_strength,
             (same_as IS NOT NULL
              OR name IN (SELECT m.same_as FROM salts m WHERE m.same_as IS NOT NULL)) AS in_group
        FROM salts
    ) s WHERE max_daily_mg IS NOT NULL OR in_group ORDER BY name`)) as unknown as SaltFacts[];
  const groups = (await tx.execute<
    { allergen: string; covers: string[] } & Record<string, unknown>
  >(sql`SELECT allergen, covers FROM allergy_groups ORDER BY allergen`)) as unknown as {
    allergen: string;
    covers: string[];
  }[];
  return {
    max_daily_mg: Object.fromEntries(
      salts.flatMap((s) => (s.max_daily_mg === null ? [] : [[s.name, Number(s.max_daily_mg)]])),
    ),
    allergy_map: Object.fromEntries(groups.map((g) => [g.allergen, g.covers])),
    same_medicine: sameMedicineOf(salts),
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
  const isUnknownSalt = drug.ingredients.length === 0 && knownSalt(drug.generic_salt) === null;
  const salts =
    drug.ingredients.length > 0
      ? drug.ingredients.map((i) => ({ salt: i.salt, strength_mg: i.strength_mg }))
      : isUnknownSalt
        ? []
        : drug.generic_salt.split('+').map((s) => ({ salt: s.trim(), strength_mg: null }));
  const schedule: Schedule = drug.schedule ?? 'OTC';
  const unchecked: readonly UncheckedFact[] | undefined = isUnknownSalt
    ? [...ALL_UNCHECKED, 'same_medicine']
    : // Nobody has said that a clinic's own brand without a schedule needs none.
      drug.source === 'custom' && drug.schedule === null
      ? [...(drug.unchecked ?? []).filter((f) => f !== 'schedule'), 'schedule']
      : drug.unchecked;
  return {
    brand: drug.brand_name,
    salts,
    schedule,
    drug_classes: drug.drug_classes,
    form: drug.dosage_form,
    units_per_admin: dosing.units_per_admin,
    admins_per_day: dosing.admins_per_day,
    ...(unchecked === undefined ? {} : { unchecked }),
  };
}
