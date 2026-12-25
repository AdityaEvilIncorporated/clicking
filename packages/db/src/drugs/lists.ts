// Whole medicine lists and pharmacist signatures (T-057). The rules live in SQL (patient 0024):
// this file only shapes the commands, signs them and reads the results. Worker-safe.
import { sql } from 'drizzle-orm';
import type { Sql } from 'postgres';
import { z } from 'zod';
import type { Tx } from '../client';
import { signMirrorPayload, type ClinicDbKeys } from '../crypto';
import { SIGNED_SCHEDULES } from '../schema';

const text = (max: number) => z.string().trim().min(1).max(max);
/** Lower case with single spaces, as `salts.name` wants it. */
const saltName = z
  .string()
  .max(300)
  .refine((s) => s !== '' && s === s.trim().replace(/\s+/g, ' ').toLowerCase(), 'not normalised');

/** One brand of an uploaded list. It has no schedule, allergy group or limit on purpose. */
export const DrugListRowSchema = z.strictObject({
  brand_name: text(300),
  product_name: text(300).nullable(),
  cdci_code: text(40),
  generic_salt: text(2000),
  strength: text(500).nullable(),
  dosage_form: text(200).nullable(),
  manufacturer: text(300).nullable(),
  ingredients: z
    .array(z.strictObject({ salt: saltName, strength_mg: z.number().positive().nullable() }))
    .min(1)
    .max(60),
});
export type DrugListRow = z.infer<typeof DrugListRowSchema>;

const source = text(300).nullable();
/** What the pharmacist signed for one substance. null = left open, so it stays "not checked". */
export const SaltSignatureSchema = z
  .strictObject({
    salt: saltName,
    schedule: z.enum(SIGNED_SCHEDULES).nullable(),
    schedule_source: source,
    /** [] = signed as "no allergy group". */
    allergy_groups: z.array(saltName).max(10).nullable(),
    allergy_words: z.array(saltName).max(20),
    allergy_source: source,
    dose_reviewed: z.boolean(),
    /** null with dose_reviewed = signed as "no daily limit". */
    max_daily_mg: z.number().positive().nullable(),
    dose_source: source,
    /** The main substance this one is the same medicine as. null = none named. */
    same_as: saltName.nullable(),
    same_as_source: source,
    /** Their strengths count the same way. Answered whenever same_as is. */
    same_strength: z.boolean().nullable(),
  })
  .refine((r) => r.schedule === null || r.schedule_source !== null, 'schedule needs a source')
  .refine((r) => r.allergy_groups === null || r.allergy_source !== null, 'allergy needs a source')
  .refine((r) => !r.dose_reviewed || r.dose_source !== null, 'dose needs a source')
  .refine((r) => r.dose_reviewed || r.max_daily_mg === null, 'a limit must be reviewed')
  .refine((r) => r.allergy_words.length === 0 || (r.allergy_groups ?? []).length > 0, 'no group')
  .refine((r) => r.same_as === null || r.same_as_source !== null, 'same medicine needs a source')
  .refine((r) => (r.same_as === null) === (r.same_strength === null), 'strengths not answered')
  .refine((r) => r.same_as !== r.salt, 'the same substance');
export type SaltSignature = z.infer<typeof SaltSignatureSchema>;

export type DrugCommand =
  | {
      action: 'start';
      list_id: string;
      release: string;
      brand_count: number;
      left_out_count: number;
    }
  | { action: 'rows'; list_id: string; rows: DrugListRow[] }
  | { action: 'ready' | 'discard'; list_id: string }
  | { action: 'activate'; list_id: string; expected_active: string | null }
  | {
      action: 'sign';
      pharmacist_name: string;
      pharmacist_reg_no: string;
      signed_on: string;
      rows: SaltSignature[];
    };

export interface DrugCommandResult {
  ok: boolean;
  code?:
    | 'NOT_FOUND'
    | 'WRONG_STATE'
    | 'INCOMPLETE'
    | 'CHANGED_MEANWHILE'
    | 'UNKNOWN_SUBSTANCE'
    | 'NOT_A_MAIN_SUBSTANCE'
    | undefined;
  names?: string[];
  signed?: number;
}

type Row = Record<string, unknown>;

/** Signs a command and runs it in a patient DB. The caller must have checked who is asking. */
export async function sendDrugCommand(
  tx: Tx,
  keys: ClinicDbKeys,
  actor: string,
  command: DrugCommand,
): Promise<DrugCommandResult> {
  const payload = JSON.stringify({ ...command, actor, issued_at: new Date().toISOString() });
  const signature = await signMirrorPayload(keys, `drug-command:${payload}`);
  const rows = await tx.execute<Row>(
    sql`SELECT app.apply_drug_command(${payload}, ${signature}) AS r`,
  );
  return rows[0]?.r as DrugCommandResult;
}

/** The same commands for tools/drug-import, connected as the database's migration owner. */
export async function runDrugCommandAsOwner(
  owner: Sql,
  command: DrugCommand,
): Promise<DrugCommandResult> {
  const [row] =
    await owner`SELECT app.run_drug_command(${JSON.stringify(command)}::text::jsonb) AS r`;
  return row?.r as DrugCommandResult;
}

export interface DrugListSummary {
  id: string;
  kind: 'cdci' | 'before';
  release: string;
  status: 'loading' | 'ready' | 'active' | 'previous' | 'retired';
  brand_count: number;
  left_out_count: number;
  uploaded_at: string;
  activated_at: string | null;
}

/** The latest lists, newest first. */
export async function listDrugLists(tx: Tx): Promise<DrugListSummary[]> {
  return (await tx.execute<Row>(sql`
    SELECT id, kind, release, status, brand_count, left_out_count, uploaded_at::text, activated_at::text
      FROM drug_lists
     ORDER BY (status = 'retired'), coalesce(activated_at, uploaded_at) DESC, id
     LIMIT 20`)) as unknown as DrugListSummary[];
}

export interface DrugListChange {
  kind: 'added' | 'changed' | 'removed';
  total: number;
  examples: { brand_name: string; before: string | null; after: string | null }[];
}

/** What activating a list would add, change and take off, with a few examples of each. */
export async function drugListChanges(
  tx: Tx,
  listId: string,
  examples = 50,
): Promise<DrugListChange[]> {
  const rows = (await tx.execute<Row>(sql`
    SELECT change, total::int AS total, brand_name, before_text, after_text
      FROM app.drug_list_changes(${listId}::uuid, ${examples}::integer)`)) as unknown as {
    change: DrugListChange['kind'];
    total: number;
    brand_name: string;
    before_text: string | null;
    after_text: string | null;
  }[];
  return (['added', 'changed', 'removed'] as const).map((kind) => {
    const mine = rows.filter((r) => r.change === kind);
    return {
      kind,
      total: mine[0]?.total ?? 0,
      examples: mine.map((r) => ({
        brand_name: r.brand_name,
        before: r.before_text,
        after: r.after_text,
      })),
    };
  });
}

export interface ReviewSheetRow {
  salt: string;
  brands: number;
  examples: string[];
  schedule: (typeof SIGNED_SCHEDULES)[number] | null;
  schedule_source: string | null;
  allergy_groups: string[] | null;
  allergy_words: string[] | null;
  allergy_source: string | null;
  dose_reviewed: boolean | null;
  max_daily_mg: number | null;
  dose_source: string | null;
  same_as: string | null;
  same_as_source: string | null;
  same_strength: boolean | null;
  pharmacist_name: string | null;
  signed_on: string | null;
}

/** The substances in the most used brands, with whatever is signed for them today. */
export async function drugReviewSheet(tx: Tx, brands = 500): Promise<ReviewSheetRow[]> {
  return (await tx.execute<Row>(sql`
    SELECT salt, brands::int AS brands, examples, schedule, schedule_source, allergy_groups,
           allergy_words, allergy_source, dose_reviewed, max_daily_mg::float8 AS max_daily_mg,
           dose_source, same_as, same_as_source, same_strength, pharmacist_name, signed_on::text AS signed_on
      FROM app.drug_review_sheet(${brands}::integer)`)) as unknown as ReviewSheetRow[];
}
