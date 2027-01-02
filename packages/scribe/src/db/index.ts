// DB side of the scribe (T-021). Patient DB: the drug matcher port and draft persistence, inside a
// transaction from getClinicDb()/withClinic() so RLS scopes every row. Control plane: the
// per-clinic scribe gate (eval runs + live switch, control migration 0007, no PHI).
// Errors carry a code only: driver messages can quote parameters (L-044).
import type { Tx } from '@clinic-os/db/client';
import { knownSalt, matchDrug, type DrugMatch } from '@clinic-os/db/drugs';
import { sql } from 'drizzle-orm';
import {
  parseEvalReport,
  scribeGateDecision,
  type ConsultScribeMode,
  type EvalDataset,
  type EvalRunMetrics,
  type GateDecision,
  type GateReason,
} from '../gate';
import type { GoogleRefusal, GoogleScribeState } from '../google';
import type { DrugCandidate, DrugMatcher } from '../matcher';
import { ScribeDraftSchema, type ScribeDraft } from '../schema';

// ───────────── Patient DB: drug matcher port ─────────────

const toCandidate = (m: DrugMatch): DrugCandidate => ({
  drug: {
    id: m.drug.id,
    brand: m.drug.brand_name,
    genericSalt: knownSalt(m.drug.generic_salt),
    strength: m.drug.strength,
    form: m.drug.dosage_form,
    schedule: m.drug.schedule,
    ingredients: m.drug.ingredients,
    drugClasses: m.drug.drug_classes,
  },
  score: m.score,
  band: m.band,
});

/** T-008's matchDrug (formulary → exact → trigram → phonetic) as the pipeline's DrugMatcher. */
export function createDbDrugMatcher(tx: Tx, opts: { doctorId?: string | null } = {}): DrugMatcher {
  return {
    async match(text: string, limit: number): Promise<DrugCandidate[]> {
      const matches = await matchDrug(tx, { text, doctorId: opts.doctorId ?? null, limit });
      return matches.map(toCandidate);
    },
  };
}

// ───────────── Patient DB: draft persistence ─────────────

export type ScribeDbErrorCode = 'invalid_draft' | 'exists' | 'denied' | 'failed';

export class ScribeDbError extends Error {
  readonly code: ScribeDbErrorCode;
  constructor(code: ScribeDbErrorCode, message: string) {
    super(message);
    this.name = 'ScribeDbError';
    this.code = code;
  }
}

const sqlState = (err: unknown): string | undefined => {
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  const code = e.cause?.code ?? e.code;
  return typeof code === 'string' ? code : undefined;
};

/**
 * Saves the scribe output as version 1 of the encounter's prescription: `ai_draft_rx` = the whole
 * ScribeDraft (kept unchanged for the edit diff), `structured_rx` = its RxDraft, the doctor's
 * working copy. Status is `draft`; approval still needs ApprovableRxSchema and the DB CHECK.
 */
export async function saveAiDraft(
  tx: Tx,
  input: { encounterId: string; draft: ScribeDraft },
): Promise<{ prescriptionId: string }> {
  const parsed = ScribeDraftSchema.safeParse(input.draft);
  if (!parsed.success) throw new ScribeDbError('invalid_draft', 'scribe draft failed validation');
  const draft = parsed.data;
  try {
    const rows = (await tx.execute<{ id: string } & Record<string, unknown>>(sql`
      INSERT INTO prescriptions (clinic_id, encounter_id, version, status, structured_rx, ai_draft_rx)
      VALUES (app.current_clinic_id(), ${input.encounterId}::uuid, 1, 'draft',
              ${JSON.stringify(draft.rx)}::text::jsonb, ${JSON.stringify(draft)}::text::jsonb)
      RETURNING id`)) as unknown as { id: string }[];
    const id = rows[0]?.id;
    if (!id) throw new ScribeDbError('failed', 'draft was not saved');
    return { prescriptionId: id };
  } catch (err) {
    if (err instanceof ScribeDbError) throw err;
    const code = sqlState(err);
    if (code === '23505') throw new ScribeDbError('exists', 'this encounter already has version 1');
    if (code === '42501' || code === '23502' || code === '23503') {
      throw new ScribeDbError('denied', 'draft not allowed for this clinic or encounter');
    }
    throw new ScribeDbError('failed', `draft save failed${code ? ` (${code})` : ''}`);
  }
}

/** Reads the stored ScribeDraft of an encounter's version 1 (null if none is visible). */
export async function loadAiDraft(tx: Tx, encounterId: string): Promise<ScribeDraft | null> {
  const rows = (await tx.execute<{ d: unknown } & Record<string, unknown>>(sql`
    SELECT ai_draft_rx AS d FROM prescriptions
     WHERE encounter_id = ${encounterId}::uuid AND version = 1`)) as unknown as { d: unknown }[];
  const d = rows[0]?.d;
  if (d === undefined || d === null) return null;
  const parsed = ScribeDraftSchema.safeParse(d);
  if (!parsed.success) throw new ScribeDbError('invalid_draft', 'stored scribe draft is invalid');
  return parsed.data;
}

// ───────────── Control plane: the per-clinic scribe gate ─────────────

export class ScribeGateError extends Error {
  readonly reason: GateReason | 'gate_rejected' | 'denied' | 'failed';
  constructor(reason: GateReason | 'gate_rejected' | 'denied' | 'failed') {
    super(`scribe gate: ${reason}`);
    this.name = 'ScribeGateError';
    this.reason = reason;
  }
}

interface RunRow extends Record<string, unknown> {
  id: string;
  dataset: EvalRunMetrics['dataset'];
  provider: string;
  ai_mode: string;
  cases: number;
  tp: number;
  fp: number;
  fn: number;
  predicted_rows: number;
  hallucinated_rows: number;
  report_sha256: string | null;
}

const toMetrics = (r: RunRow): EvalRunMetrics => ({
  dataset: r.dataset,
  provider: r.provider,
  aiMode: r.ai_mode,
  cases: r.cases,
  tp: r.tp,
  fp: r.fp,
  fn: r.fn,
  predictedRows: r.predicted_rows,
  hallucinatedRows: r.hallucinated_rows,
  reportSha256: r.report_sha256,
});

/**
 * Records an eval run strictly from `pnpm evals --json` report output (no hand-typed metrics
 * path). Stores the SHA-256 of the report JSON; control triggers enforce `recorded_at` and turn
 * the scribe off automatically if the run fails.
 */
export async function recordScribeEvalRun(
  tx: Tx,
  input: {
    clinicId: string;
    reportJson: string;
    dataset?: EvalDataset;
    pipelineVersion?: string;
    recordedBy: string | null;
  },
): Promise<{ id: string; reportSha256: string }> {
  let parsed: Awaited<ReturnType<typeof parseEvalReport>>;
  try {
    parsed = await parseEvalReport(input.reportJson, {
      ...(input.dataset ? { dataset: input.dataset } : {}),
      ...(input.pipelineVersion ? { pipelineVersion: input.pipelineVersion } : {}),
    });
  } catch {
    throw new ScribeGateError('failed');
  }
  const m = parsed.metrics;
  try {
    const rows = (await tx.execute<{ id: string } & Record<string, unknown>>(sql`
      INSERT INTO scribe_eval_runs (clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn,
                                    predicted_rows, hallucinated_rows, pipeline_version,
                                    report_sha256, model_id, reading, recorded_by)
      VALUES (${input.clinicId}::uuid, ${m.dataset}, ${m.provider}, ${m.aiMode}, ${m.cases},
              ${m.tp}, ${m.fp}, ${m.fn}, ${m.predictedRows}, ${m.hallucinatedRows},
              ${parsed.pipelineVersion}, ${m.reportSha256}, ${m.modelId ?? null},
              ${m.reading ?? null}, ${input.recordedBy}::uuid)
      RETURNING id`)) as unknown as { id: string }[];
    const id = rows[0]?.id;
    if (!id) throw new ScribeGateError('failed');
    return { id, reportSha256: m.reportSha256 };
  } catch (err) {
    if (err instanceof ScribeGateError) throw err;
    throw new ScribeGateError(sqlState(err) === '42501' ? 'denied' : 'failed');
  }
}

/** Is this database a marked test system in test-data mode? Decided by control migration 0024. */
const TEST_ALLOWED = sql`app.scribe_test_allowed()`;

/**
 * Marks this database as holding test data only. The database refuses it for every login but the
 * one that runs migrations, and clears it for good when the system goes on real data.
 */
export async function markTestSystem(tx: Tx): Promise<void> {
  const rows = (await tx.execute(sql`
    UPDATE system_settings SET test_system = true
     WHERE id = 1 AND data_mode = 'synthetic' RETURNING id`)) as unknown as { id: number }[];
  if (rows.length === 0) throw new Error('this system is on real data, so it is not a test system');
}

async function latestRun(tx: Tx, clinicId: string): Promise<RunRow | null> {
  const rows = (await tx.execute<RunRow>(sql`
    SELECT id, dataset, provider, ai_mode, cases, tp, fp, fn, predicted_rows,
           hallucinated_rows, report_sha256
      FROM scribe_eval_runs WHERE clinic_id = ${clinicId}::uuid
     ORDER BY recorded_at DESC, id DESC LIMIT 1`)) as unknown as RunRow[];
  return rows[0] ?? null;
}

/**
 * Turns the ambient scribe on or off for a clinic. On requires the latest eval run to pass the
 * gate; the DB trigger re-checks it, so no caller (super admin included) can override it.
 */
export async function setScribeLive(
  tx: Tx,
  input: { clinicId: string; live: boolean; changedBy: string | null },
): Promise<{ live: boolean; evalRunId: string | null }> {
  const latest = await latestRun(tx, input.clinicId);
  if (input.live) {
    const [row] = (await tx.execute<{ ok: boolean } & Record<string, unknown>>(
      sql`SELECT ${TEST_ALLOWED} AS ok`,
    )) as unknown as { ok: boolean }[];
    const decision = scribeGateDecision(latest ? toMetrics(latest) : null, {
      testAllowed: row?.ok === true,
    });
    if (!decision.allowed) throw new ScribeGateError(decision.reason);
  }
  const runId = latest?.id ?? null;
  try {
    await tx.execute(sql`
      INSERT INTO clinic_scribe_settings (clinic_id, live, eval_run_id, changed_by)
      VALUES (${input.clinicId}::uuid, ${input.live}, ${runId}::uuid, ${input.changedBy}::uuid)
      ON CONFLICT (clinic_id) DO UPDATE
        SET live = EXCLUDED.live, eval_run_id = EXCLUDED.eval_run_id, changed_by = EXCLUDED.changed_by`);
  } catch (err) {
    const code = sqlState(err);
    // The DB trigger refused (e.g. a newer run landed between the check and the write).
    if (code === '23514') throw new ScribeGateError('gate_rejected');
    throw new ScribeGateError(code === '42501' ? 'denied' : 'failed');
  }
  return { live: input.live, evalRunId: runId };
}

export interface ScribeModeInfo {
  mode: ConsultScribeMode;
  /** Ambient is open for made-up speech only; the screen must say so. */
  testOnly: boolean;
  live: boolean;
  evalRunId: string | null;
  gate: GateDecision;
  /** Set while the clinic uses paid Google (T-095). `mode` above then says nothing about it. */
  google: GoogleScribeStatus | null;
}

/** What control 0031 answers for a clinic whose paid Google switch is on. */
export interface GoogleScribeStatus extends GoogleScribeState {
  modelId: string;
  testOnly: boolean;
  /** Voice works without a passed test, because a Super Admin switched it off (control 0050). */
  untested: boolean;
}

interface GoogleStatusJson {
  model_id: string;
  refusal: GoogleRefusal | null;
  start_refusal: GoogleRefusal | null;
  test_only: boolean;
  untested: boolean;
}

/**
 * Asks the database for permission to send one recording to paid Google, and writes the call down
 * with the most it should cost. Call it right before the sound leaves.
 */
export async function beginGoogleScribeCall(
  tx: Tx,
  input: { modelId: string; seconds: number; reservePaise: number },
): Promise<{ callId: string } | { refusal: GoogleRefusal | 'scribe_not_live' }> {
  const rows = (await tx.execute(sql`
    SELECT app.google_scribe_begin(${input.modelId}, ${input.seconds}::int,
                                   ${input.reservePaise}::int) AS answer`)) as unknown as {
    answer: { call_id?: string; refusal?: GoogleRefusal | 'scribe_not_live' };
  }[];
  const answer = rows[0]?.answer;
  if (answer?.call_id) return { callId: answer.call_id };
  return { refusal: answer?.refusal ?? 'scribe_not_live' };
}

/** Replaces the reserved cost of a call with the real one. */
export async function settleGoogleScribeCall(
  tx: Tx,
  input: { callId: string; costPaise: number },
): Promise<void> {
  await tx.execute(
    sql`SELECT app.google_scribe_settle(${input.callId}::uuid, ${input.costPaise}::int)`,
  );
}

/**
 * What the consult screen may offer: ambient only when the switch is on AND the gate still passes.
 * `appEnv` = APP_ENV: production, or a server that does not say what it is, never opens for a test.
 */
export async function getScribeMode(
  tx: Tx,
  clinicId: string,
  { appEnv }: { appEnv?: string | undefined } = {},
): Promise<ScribeModeInfo> {
  const rows = (await tx.execute<
    { live: boolean; test_allowed: boolean; google: GoogleStatusJson | null } & Record<
      string,
      unknown
    >
  >(sql`
    SELECT coalesce((SELECT live FROM clinic_scribe_settings
                      WHERE clinic_id = ${clinicId}::uuid), false) AS live,
           ${TEST_ALLOWED} AS test_allowed,
           app.google_scribe_status(${clinicId}::uuid) AS google`)) as unknown as {
    live: boolean;
    test_allowed: boolean;
    google: GoogleStatusJson | null;
  }[];
  const g = rows[0]?.google ?? null;
  const live = rows[0]?.live ?? false;
  const latest = await latestRun(tx, clinicId);
  const testAllowed = Boolean(appEnv) && appEnv !== 'production' && rows[0]?.test_allowed === true;
  const gate = scribeGateDecision(latest ? toMetrics(latest) : null, { testAllowed });
  const open = live && gate.allowed;
  return {
    mode: open ? 'ambient' : 'dictation_or_manual',
    testOnly: open && gate.testOnly,
    live,
    evalRunId: latest?.id ?? null,
    gate,
    google: g && {
      modelId: g.model_id,
      refusal: g.refusal,
      startRefusal: g.start_refusal,
      testOnly: g.test_only,
      untested: g.untested,
    },
  };
}
