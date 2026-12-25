import { randomUUID } from 'node:crypto';
import { createDb, withClinic } from '@clinic-os/db/client';
import {
  asRole,
  attempt,
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_OWNER_URL,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import type { RxDraft } from '@clinic-os/schemas';
import { createScribeProvider } from '@clinic-os/station/ai';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createDbDrugMatcher,
  getScribeMode,
  loadAiDraft,
  markTestSystem,
  recordScribeEvalRun,
  saveAiDraft,
  ScribeDbError,
  ScribeGateError,
  setScribeLive,
} from '../src/db';
import { extractEncounter, type EvalRunMetrics } from '../src/index';

/*
 * T-021 DB tests. Patient DB: the scribe draft is saved as prescriptions version 1 under RLS, the
 * DB matcher (T-008 matchDrug) feeds the pipeline, and approval still hits the null-dose CHECK.
 * Control plane: the per-clinic scribe gate (control 0007) binds every role, super admin included.
 * Synthetic data only.
 */

const s = openStack();
const patientDb = createDb(PATIENT_APP_URL, { max: 1 });
const controlDb = createDb(CONTROL_APP_URL, { max: 1 });
const ownerDb = createDb(CONTROL_OWNER_URL, { max: 1 });
let w: World;
const tag = randomUUID().slice(0, 8);
const BRAND = `Testdolo${tag} 650`;

afterAll(async () => {
  await Promise.all([s.end(), patientDb.sql.end(), controlDb.sql.end(), ownerDb.sql.end()]);
});

beforeAll(async () => {
  w = await buildWorld(s);
  await s.patient`INSERT INTO drugs_master (brand_name, generic_salt, source, ingredients, drug_classes)
    VALUES (${BRAND}, 'testamol', 'brand_csv', ${s.patient.json([{ salt: 'testamol', strength_mg: 650 }])}, '{}'::text[])`;
});

async function newEncounter(clinic: World['a']): Promise<string> {
  const id = randomUUID();
  await s.patient`INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status)
    VALUES (${id}, ${clinic.clinicId}, ${clinic.patientId}, ${clinic.doctorId}, 7, 'in_consult')`;
  return id;
}

const TRANSCRIPT = [
  'PATIENT: Teen din se bukhar hai.',
  `DOCTOR: ${BRAND} ek goli din mein teen baar, paanch din.`,
  'DOCTOR: Aur ek goli Testmet bhi de do.',
].join('\n');

const MODEL_DRAFT: RxDraft = {
  chief_complaints: [],
  diagnosis: [],
  investigations: [],
  advice: [],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: null,
  audio_quality: 'ok',
  medications: [
    {
      brand: BRAND,
      generic_salt: null,
      dose: '1 tablet',
      frequency: 'TDS',
      duration: { value: 5, unit: 'days' },
      route: 'oral',
      instructions: null,
      source_quote: `${BRAND} ek goli din mein teen baar, paanch din`,
      confidence: 0.9,
    },
    {
      // Planted: the model invented a strength, frequency and duration.
      brand: 'Testmet 500',
      generic_salt: null,
      dose: '1 tablet',
      frequency: 'BD',
      duration: { value: 30, unit: 'days' },
      route: null,
      instructions: null,
      source_quote: 'Aur ek goli Testmet bhi de do',
      confidence: 0.6,
    },
  ],
};

const doctorCtx = (c: World['a']) => ({ userId: c.doctorId, clinicId: c.clinicId });

async function runPipeline(c: World['a']) {
  return withClinic(patientDb.db, doctorCtx(c), (tx) =>
    extractEncounter({
      provider: createScribeProvider({ AI_MODE: 'mock' }, { mock: { draft: MODEL_DRAFT } }),
      source: { kind: 'transcript', transcript: { text: TRANSCRIPT } },
      matcher: createDbDrugMatcher(tx, { doctorId: c.doctorId }),
    }),
  );
}

describe('patient DB: scribe draft persistence under RLS', () => {
  it('runs the pipeline with the DB matcher and saves ai_draft_rx as version 1 (draft)', async () => {
    const draft = await runPipeline(w.a);
    expect(draft.rx.medications[0]).toMatchObject({
      brand: BRAND,
      generic_salt: 'testamol',
      dose: '1 tablet',
    });
    expect(draft.review[0]?.status).toBe('GREEN');
    expect(draft.review[0]?.match?.drug_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(draft.rx.medications[1]).toMatchObject({
      brand: 'Testmet',
      frequency: null,
      duration: null,
    });
    expect(draft.review[1]?.status).toBe('RED');

    const encounterId = await newEncounter(w.a);
    const { prescriptionId } = await withClinic(patientDb.db, doctorCtx(w.a), (tx) =>
      saveAiDraft(tx, { encounterId, draft }),
    );
    const [row] = await s.patient<
      { version: number; status: string; ai: string; rx: string; same: boolean }[]
    >`SELECT version, status, jsonb_typeof(ai_draft_rx) AS ai, jsonb_typeof(structured_rx) AS rx,
             structured_rx = ai_draft_rx -> 'rx' AS same
        FROM prescriptions WHERE id = ${prescriptionId}`;
    expect(row).toEqual({ version: 1, status: 'draft', ai: 'object', rx: 'object', same: true });

    const back = await withClinic(patientDb.db, doctorCtx(w.a), (tx) =>
      loadAiDraft(tx, encounterId),
    );
    expect(back).toEqual(draft);
  });

  it('a second save for the same encounter is refused (exists)', async () => {
    const draft = await runPipeline(w.a);
    const encounterId = await newEncounter(w.a);
    await withClinic(patientDb.db, doctorCtx(w.a), (tx) => saveAiDraft(tx, { encounterId, draft }));
    await expect(
      withClinic(patientDb.db, doctorCtx(w.a), (tx) => saveAiDraft(tx, { encounterId, draft })),
    ).rejects.toMatchObject({ code: 'exists' });
  });

  it("Clinic B can neither read nor write Clinic A's scribe draft", async () => {
    const draft = await runPipeline(w.a);
    const encounterId = await newEncounter(w.a);
    await withClinic(patientDb.db, doctorCtx(w.a), (tx) => saveAiDraft(tx, { encounterId, draft }));
    const seen = await withClinic(patientDb.db, doctorCtx(w.b), (tx) =>
      loadAiDraft(tx, encounterId),
    );
    expect(seen).toBeNull();

    const other = await newEncounter(w.a);
    const err = await withClinic(patientDb.db, doctorCtx(w.b), (tx) =>
      saveAiDraft(tx, { encounterId: other, draft }),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ScribeDbError);
    expect((err as ScribeDbError).code).toBe('denied');
    expect((err as ScribeDbError).message).not.toContain(BRAND);
  });

  it('an invalid draft is refused before any query', async () => {
    const encounterId = await newEncounter(w.a);
    await expect(
      withClinic(patientDb.db, doctorCtx(w.a), (tx) =>
        saveAiDraft(tx, { encounterId, draft: { version: 1 } as never }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_draft' });
  });

  it('approval of the saved draft (null doses) is still refused by the DB CHECK', async () => {
    const draft = await runPipeline(w.a);
    const encounterId = await newEncounter(w.a);
    const { prescriptionId } = await withClinic(patientDb.db, doctorCtx(w.a), (tx) =>
      saveAiDraft(tx, { encounterId, draft }),
    );
    const r = await asRole(s.patientApp, doctorCtx(w.a), (q) =>
      attempt(
        q,
        `UPDATE prescriptions SET status = 'approved', approved_at = now(), approved_by = $2 WHERE id = $1`,
        [prescriptionId, w.a.doctorId],
      ),
    );
    expect(r.ok).toBe(false);
    expect(r.message).toContain('prescriptions_approved_rx_complete');
  });
});

// ───────────── Control plane: the scribe gate ─────────────

const PASS: EvalRunMetrics = {
  dataset: 'owner_clips',
  provider: 'vertex',
  aiMode: 'vertex_mumbai',
  cases: 30,
  tp: 60,
  fp: 1,
  fn: 2,
  predictedRows: 61,
  hallucinatedRows: 0,
};
const ownerCtx = (c: World['a']) => ({ userId: c.ownerId, clinicId: c.clinicId });
const superCtx = () => ({ userId: w.superAdminId, clinicId: w.a.clinicId });

function buildReportJson(metrics: EvalRunMetrics, pipelineVersion = 'test-1'): string {
  const cases = Array.from({ length: metrics.cases }, (_, i) => ({
    caseId: `c${String(i + 1).padStart(3, '0')}`,
    tp: i === 0 ? metrics.tp : 0,
    fp: i === 0 ? metrics.fp : 0,
    fn: i === 0 ? metrics.fn : 0,
    predictedRows: i === 0 ? metrics.predictedRows : 0,
    hallucinatedRows: i === 0 ? metrics.hallucinatedRows : 0,
  }));
  return JSON.stringify({
    adapter: `pipeline:${metrics.provider}`,
    dataset: metrics.dataset,
    provider: metrics.provider,
    aiMode: metrics.aiMode,
    pipelineVersion,
    summary: {
      cases: metrics.cases,
      tp: metrics.tp,
      fp: metrics.fp,
      fn: metrics.fn,
      predictedRows: metrics.predictedRows,
      hallucinatedRows: metrics.hallucinatedRows,
    },
    gate: {
      pass: metrics.hallucinatedRows === 0,
      failures: [],
    },
    cases,
  });
}

async function record(clinicId: string, metrics: EvalRunMetrics): Promise<string> {
  const { id } = await withClinic(controlDb.db, superCtx(), (tx) =>
    recordScribeEvalRun(tx, {
      clinicId,
      reportJson: buildReportJson(metrics),
      dataset: metrics.dataset,
      pipelineVersion: 'test-1',
      recordedBy: w.superAdminId,
    }),
  );
  return id;
}

const reason = (e: unknown): string | null => (e instanceof ScribeGateError ? e.reason : null);

describe('control plane: per-clinic scribe gate (no override)', () => {
  it('a synthetic-gold run (the world default) cannot open the gate, via the API or SQL', async () => {
    const err = await withClinic(controlDb.db, ownerCtx(w.b), (tx) =>
      setScribeLive(tx, { clinicId: w.b.clinicId, live: true, changedBy: w.b.ownerId }),
    ).catch((e: unknown) => e);
    expect(reason(err)).toBe('not_owner_clips');
    const direct = await s.control.begin((q) =>
      attempt(
        q,
        `UPDATE clinic_scribe_settings SET live = true,
                eval_run_id = (SELECT id FROM scribe_eval_runs WHERE clinic_id = $1 LIMIT 1)
          WHERE clinic_id = $1`,
        [w.b.clinicId],
      ),
    );
    expect(direct.code).toBe('23514');
  });

  it('a clinic with no eval run at all cannot turn it on, even as the migration owner', async () => {
    const clinicId = randomUUID();
    await s.control`INSERT INTO clinics (id, name, slug, data_region)
      VALUES (${clinicId}, 'Test Clinic N', ${`test-n-${clinicId.slice(0, 8)}`}, 'ap-mumbai-1')`;
    const direct = await s.control.begin((q) =>
      attempt(q, `INSERT INTO clinic_scribe_settings (clinic_id, live) VALUES ($1, true)`, [
        clinicId,
      ]),
    );
    expect(direct.code).toBe('23514');
    expect(direct.message).toContain('no eval run');
  });

  it('a failing latest run keeps it off even for a super admin writing the row directly', async () => {
    const runId = await record(w.a.clinicId, { ...PASS, hallucinatedRows: 1 });
    const err = await withClinic(controlDb.db, superCtx(), (tx) =>
      setScribeLive(tx, { clinicId: w.a.clinicId, live: true, changedBy: w.superAdminId }),
    ).catch((e: unknown) => e);
    expect(reason(err)).toBe('hallucinated_doses');
    const direct = await asRole(s.controlApp, superCtx(), (q) =>
      attempt(
        q,
        `UPDATE clinic_scribe_settings SET live = true, eval_run_id = $2 WHERE clinic_id = $1`,
        [w.a.clinicId, runId],
      ),
    );
    expect(direct.ok).toBe(false);
    expect(direct.message).toContain('scribe gate');
  });

  it('synthetic-gold, mock or non-Mumbai runs cannot open the gate', async () => {
    for (const m of [
      { ...PASS, dataset: 'synthetic_gold' as const },
      { ...PASS, provider: 'mock' },
      { ...PASS, aiMode: 'dev_synthetic' },
    ]) {
      const runId = await record(w.a.clinicId, m);
      const direct = await s.control.begin((q) =>
        attempt(
          q,
          `UPDATE clinic_scribe_settings SET live = true, eval_run_id = $2 WHERE clinic_id = $1`,
          [w.a.clinicId, runId],
        ),
      );
      expect(direct.code).toBe('23514');
    }
  });

  it('a passing latest run lets the owner turn it on; the consult screen gets ambient', async () => {
    const before = await withClinic(controlDb.db, ownerCtx(w.a), (tx) =>
      getScribeMode(tx, w.a.clinicId),
    );
    expect(before.mode).toBe('dictation_or_manual');
    const runId = await record(w.a.clinicId, PASS);
    const on = await withClinic(controlDb.db, ownerCtx(w.a), (tx) =>
      setScribeLive(tx, { clinicId: w.a.clinicId, live: true, changedBy: w.a.ownerId }),
    );
    expect(on).toEqual({ live: true, evalRunId: runId });
    const mode = await withClinic(controlDb.db, ownerCtx(w.a), (tx) =>
      getScribeMode(tx, w.a.clinicId),
    );
    expect(mode).toMatchObject({
      mode: 'ambient',
      live: true,
      evalRunId: runId,
      gate: { allowed: true },
    });
  });

  it('an older passing run cannot be used once a newer run exists', async () => {
    const old = await record(w.a.clinicId, PASS);
    await record(w.a.clinicId, PASS);
    const direct = await s.control.begin((q) =>
      attempt(
        q,
        `UPDATE clinic_scribe_settings SET live = true, eval_run_id = $2 WHERE clinic_id = $1`,
        [w.a.clinicId, old],
      ),
    );
    expect(direct.code).toBe('23514');
  });

  it('a newer failing run switches the scribe off automatically', async () => {
    await record(w.a.clinicId, PASS);
    await withClinic(controlDb.db, ownerCtx(w.a), (tx) =>
      setScribeLive(tx, { clinicId: w.a.clinicId, live: true, changedBy: w.a.ownerId }),
    );
    await record(w.a.clinicId, { ...PASS, tp: 40, fn: 25 });
    const mode = await withClinic(controlDb.db, ownerCtx(w.a), (tx) =>
      getScribeMode(tx, w.a.clinicId),
    );
    expect(mode).toMatchObject({
      mode: 'dictation_or_manual',
      live: false,
      gate: { reason: 'drug_f1_below_gate' },
    });
  });

  it('a doctor (not owner) and another clinic cannot flip the switch or read the runs', async () => {
    await record(w.a.clinicId, PASS);
    const doc = await withClinic(
      controlDb.db,
      { userId: w.a.doctorId, clinicId: w.a.clinicId },
      (tx) => setScribeLive(tx, { clinicId: w.a.clinicId, live: true, changedBy: w.a.doctorId }),
    ).catch((e: unknown) => e);
    expect(reason(doc)).toBe('denied');
    const bRuns = await asRole(
      s.controlApp,
      ownerCtx(w.b),
      (q) => q`SELECT count(*)::int AS n FROM scribe_eval_runs WHERE clinic_id = ${w.a.clinicId}`,
    );
    expect(bRuns[0]?.n).toBe(0);
    const bWrite = await asRole(s.controlApp, ownerCtx(w.b), (q) =>
      attempt(q, `INSERT INTO clinic_scribe_settings (clinic_id, live) VALUES ($1, false)`, [
        w.a.clinicId,
      ]),
    );
    expect(bWrite.ok).toBe(false);
  });

  it('only a super admin records runs, as themselves; runs are append-only', async () => {
    const ownerRecord = await withClinic(controlDb.db, ownerCtx(w.a), (tx) =>
      recordScribeEvalRun(tx, {
        clinicId: w.a.clinicId,
        reportJson: buildReportJson(PASS, 'x'),
        dataset: PASS.dataset,
        pipelineVersion: 'x',
        recordedBy: w.a.ownerId,
      }),
    ).catch((e: unknown) => e);
    expect(reason(ownerRecord)).toBe('denied');
    const id = await record(w.a.clinicId, PASS);
    const upd = await s.control.begin((q) =>
      attempt(q, `UPDATE scribe_eval_runs SET hallucinated_rows = 0 WHERE id = $1`, [id]),
    );
    expect(upd.ok).toBe(false);
    const del = await s.control.begin((q) =>
      attempt(q, `DELETE FROM scribe_eval_runs WHERE id = $1`, [id]),
    );
    expect(del.ok).toBe(false);
  });

  it('T-031: future-dated passing run cannot pin itself as latest; failing run after it becomes latest', async () => {
    const hash = 'a'.repeat(64);
    const [futurePass] = await s.control<{ id: string; recorded_at: string }[]>`
      INSERT INTO scribe_eval_runs (
        clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn,
        predicted_rows, hallucinated_rows, pipeline_version, report_sha256, recorded_at
      ) VALUES (
        ${w.a.clinicId}, 'owner_clips', 'vertex', 'vertex_mumbai', 30, 60, 1, 2,
        61, 0, 'future-1', ${hash}, now() + interval '30 days'
      ) RETURNING id, recorded_at`;
    const failingId = await record(w.a.clinicId, { ...PASS, hallucinatedRows: 1 });
    expect(futurePass?.id).toBeTruthy();

    const mode = await withClinic(controlDb.db, ownerCtx(w.a), (tx) =>
      getScribeMode(tx, w.a.clinicId),
    );
    expect(mode.evalRunId).toBe(failingId);
    expect(mode.mode).toBe('dictation_or_manual');
    expect(mode.gate.allowed).toBe(false);

    const err = await withClinic(controlDb.db, superCtx(), (tx) =>
      setScribeLive(tx, { clinicId: w.a.clinicId, live: true, changedBy: w.superAdminId }),
    ).catch((e: unknown) => e);
    expect(reason(err)).toBe('hallucinated_doses');
  });

  it('T-031: an eval run without report_sha256 cannot open the gate', async () => {
    const [unhashed] = await s.control<{ id: string }[]>`
      INSERT INTO scribe_eval_runs (
        clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn,
        predicted_rows, hallucinated_rows, pipeline_version
      ) VALUES (
        ${w.a.clinicId}, 'owner_clips', 'vertex', 'vertex_mumbai', 30, 60, 0, 0,
        60, 0, 'unhashed-1'
      ) RETURNING id`;
    const direct = await s.control.begin((q) =>
      attempt(
        q,
        `UPDATE clinic_scribe_settings SET live = true, eval_run_id = $2 WHERE clinic_id = $1`,
        [w.a.clinicId, unhashed?.id],
      ),
    );
    expect(direct.code).toBe('23514');
  });
});

// ───────────── Control plane: trying it on a test system (T-125, control 0024) ─────────────

describe('control plane: the scribe on a test system', () => {
  const TEST_PASS: EvalRunMetrics = { ...PASS, provider: 'gemini_dev', aiMode: 'dev_synthetic' };
  const mark = (on: boolean) =>
    s.control`UPDATE system_settings SET test_system = ${on} WHERE id = 1`;
  const dataMode = (mode: 'real' | 'synthetic') =>
    s.control`UPDATE system_settings SET data_mode = ${mode} WHERE id = 1`;
  const turnOn = () =>
    withClinic(controlDb.db, ownerCtx(w.a), (tx) =>
      setScribeLive(tx, { clinicId: w.a.clinicId, live: true, changedBy: w.a.ownerId }),
    );
  const modeFor = (appEnv?: string) =>
    withClinic(controlDb.db, ownerCtx(w.a), (tx) => getScribeMode(tx, w.a.clinicId, { appEnv }));
  /** What the database says, with none of our code in between. */
  const liveInDb = async () => {
    const [row] = await s.control<{ live: boolean }[]>`
      SELECT live FROM clinic_scribe_settings WHERE clinic_id = ${w.a.clinicId}`;
    return row?.live;
  };
  const rawOn = (runId: string) =>
    s.control.begin((q) =>
      attempt(
        q,
        `UPDATE clinic_scribe_settings SET live = true, eval_run_id = $2 WHERE clinic_id = $1`,
        [w.a.clinicId, runId],
      ),
    );

  beforeAll(async () => {
    await s.control`INSERT INTO system_settings (id) VALUES (1) ON CONFLICT DO NOTHING`;
  });
  beforeEach(async () => {
    await dataMode('synthetic');
    await mark(true);
  });
  afterAll(async () => {
    await dataMode('synthetic');
    await mark(false);
  });

  it('a passing run on made-up speech opens it, marked as a test, and never on production', async () => {
    await record(w.a.clinicId, TEST_PASS);
    expect((await turnOn()).live).toBe(true);
    expect(await modeFor('preview')).toMatchObject({ mode: 'ambient', testOnly: true });
    for (const env of ['production', '', undefined]) {
      expect(await modeFor(env)).toMatchObject({ mode: 'dictation_or_manual', testOnly: false });
    }
  });

  it('a run of the India pipeline is not a test, wherever it is', async () => {
    await record(w.a.clinicId, PASS);
    await turnOn();
    for (const env of ['production', 'preview']) {
      expect(await modeFor(env)).toMatchObject({ mode: 'ambient', testOnly: false });
    }
  });

  it('keeps the limits, and the stand-in never counts', async () => {
    for (const m of [
      { ...TEST_PASS, hallucinatedRows: 1 },
      { ...TEST_PASS, tp: 50, fp: 5, fn: 5 }, // 90.9%
      { ...TEST_PASS, dataset: 'synthetic_gold' as const },
      { ...TEST_PASS, provider: 'mock' },
      { ...TEST_PASS, aiMode: 'mock' },
    ]) {
      expect((await rawOn(await record(w.a.clinicId, m))).code).toBe('23514');
    }
  });

  it('needs the mark, and a newer failing run closes it', async () => {
    await mark(false);
    const runId = await record(w.a.clinicId, TEST_PASS);
    expect((await rawOn(runId)).code).toBe('23514');
    await withClinic(ownerDb.db, superCtx(), (tx) => markTestSystem(tx));
    expect((await rawOn(runId)).ok).toBe(true);
    await record(w.a.clinicId, { ...TEST_PASS, hallucinatedRows: 1 });
    expect(await liveInDb()).toBe(false);
  });

  it('real data closes it, clears the mark for good and refuses to open it again', async () => {
    const runId = await record(w.a.clinicId, TEST_PASS);
    await turnOn();
    await dataMode('real');
    expect(await liveInDb()).toBe(false);
    expect((await rawOn(runId)).code).toBe('23514');
    await expect(withClinic(ownerDb.db, superCtx(), (tx) => markTestSystem(tx))).rejects.toThrow(
      'real data',
    );
    await dataMode('synthetic');
    expect(await liveInDb()).toBe(false);
    expect((await rawOn(runId)).code).toBe('23514');
  });

  it('taking the mark away closes it; a clinic opened by the India pipeline stays open', async () => {
    await record(w.a.clinicId, TEST_PASS);
    await turnOn();
    await mark(false);
    expect(await liveInDb()).toBe(false);
    await record(w.a.clinicId, PASS);
    await turnOn();
    await dataMode('real');
    expect(await liveInDb()).toBe(true);
  });

  it('the app login can not mark a system, not even for a super admin', async () => {
    await mark(false);
    const tried = await asRole(s.controlApp, superCtx(), (q) =>
      attempt(q, `UPDATE system_settings SET test_system = true WHERE id = 1`, []),
    );
    expect(tried.code).toBe('42501');
    const [row] = await s.control<{ test_system: boolean }[]>`
      SELECT test_system FROM system_settings WHERE id = 1`;
    expect(row?.test_system).toBe(false);
  });
});
