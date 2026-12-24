import { createClinicDbRouter, createDb } from '@clinic-os/db';
import { withClinic } from '@clinic-os/db/client';
import { getScribeMode } from '@clinic-os/scribe/db';
import {
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  PATIENT_SWEEPER_URL,
  type World,
} from '@clinic-os/db/testing';
import { CONSENT_NOTICE_VERSION, type Role } from '@clinic-os/schemas';
import { createDbEntitlements, type DockEnv } from '@clinic-os/dock-sdk/server';
import { createDockApi } from '@clinic-os/station/server';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { manifest, settings } from '../manifest';
import {
  createAmbientScribeApi,
  createSqlSweepAudit,
  defaultDeps,
  readVoiceConsent,
  runSweep,
} from '../api';
import { AUDIO_ROOT, bundleKey, finishedMarkerKey } from '../api/keys';

/*
 * The dock's routes over the real patient DB (SQL repo through the T-018 router, RLS, has_dock)
 * with memory storage standing in for GCS: chunks → Finish → wipe → audit_logs row as the user;
 * Discard; another clinic can't touch the session; the cron sweeper audits through the router.
 */

const s = openStack();
const control = createDb(CONTROL_APP_URL, { max: 2 });
const router = createClinicDbRouter({
  control: control.db,
  defaultPatientDatabaseUrl: PATIENT_APP_URL,
  encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
});
const sweeperDb = createDb(PATIENT_SWEEPER_URL, { max: 1 });
const storage = createMemoryStorage();
const api = createAmbientScribeApi({ ...defaultDeps, storage: () => storage });
let w: World;
/** Set to true to make the scribe gate unreadable (control plane down). */
let gateDown = false;

function as(ctx: { userId: string; clinicId: string }, role: Role = 'doctor') {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', ctx);
    c.set('role', role);
    await next();
  });
  app.route(
    '/',
    createDockApi({
      docks: [{ manifest, settings, api }],
      entitlements: createDbEntitlements(control.db),
      clinicDb: router,
      // As apps/api passes it in: the real gate, on the control connection it already has.
      scribeLive: async () => {
        if (gateDown) throw new Error('control plane down');
        const info = await withClinic(control.db, ctx, (tx) => getScribeMode(tx, ctx.clinicId));
        return info.mode === 'ambient';
      },
    }),
  );
  return app;
}
const chunk = (app: Hono<DockEnv>, enc: string, session: string, seq: number) =>
  app.request(`/api/d/ambient-scribe/encounters/${enc}/chunks`, {
    method: 'POST',
    headers: {
      'content-type': 'audio/webm',
      'x-scribe-session': session,
      'x-scribe-seq': String(seq),
    },
    body: new TextEncoder().encode(`SYNTHAUDIO-${seq}`.padEnd(100, '.')),
  });
const finish = (app: Hono<DockEnv>, enc: string, session: string, seqs: number[]) =>
  app.request(`/api/d/ambient-scribe/encounters/${enc}/finish`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: session, seqs }),
  });
const keepalive = (app: Hono<DockEnv>, enc: string, session: string) =>
  app.request(`/api/d/ambient-scribe/encounters/${enc}/sessions/${session}/keepalive`, {
    method: 'POST',
  });

/** Opens or closes a clinic's scribe gate through the real trigger (a passing synthetic run). */
async function setScribeLive(clinicId: string, live: boolean) {
  const [run] = await s.control`
    INSERT INTO scribe_eval_runs (clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn,
                                  predicted_rows, hallucinated_rows, pipeline_version, report_sha256)
    VALUES (${clinicId}, 'owner_clips', 'vertex', 'vertex_mumbai', 30, 60, 1, 2, 61, 0, 'test',
            ${'0'.repeat(64)})
    RETURNING id`;
  await s.control`UPDATE clinic_scribe_settings SET live = ${live}, eval_run_id = ${run?.id as string}
                   WHERE clinic_id = ${clinicId}`;
}
const recordConsent = (c: World['a'], granted: boolean, purpose = 'ambient_recording') =>
  s.patient`INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
            VALUES (${c.clinicId}, ${c.patientId}, ${purpose}, ${granted}, ${CONSENT_NOTICE_VERSION}, 'en', ${c.ownerId})`;

beforeAll(async () => {
  w = await buildWorld(s);
  await setScribeLive(w.a.clinicId, true);
  await setScribeLive(w.b.clinicId, true);
});
afterAll(async () => {
  await Promise.all([s.end(), router.close(), control.sql.end(), sweeperDb.sql.end()]);
});

const setDock = async (on: boolean) => {
  for (const c of [w.a, w.b]) {
    await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                    VALUES (${c.clinicId}, 'ambient-scribe', ${on}, 'override')
                    ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = EXCLUDED.enabled`;
  }
};

describe('ambient-scribe over the real database', () => {
  beforeEach(async () => {
    for (const k of await storage.list(AUDIO_ROOT)) await storage.delete(k);
  });

  it('is 403 while the dock is switched off for the clinic', async () => {
    await setDock(false);
    const a = as({ userId: w.a.doctorId, clinicId: w.a.clinicId });
    expect((await chunk(a, w.a.encounterId, randomUUID(), 0)).status).toBe(403);
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('records, finishes, wipes the audio and audits it as the doctor', async () => {
    await setDock(true);
    const a = as({ userId: w.a.doctorId, clinicId: w.a.clinicId });
    const sid = randomUUID();
    expect((await chunk(a, w.a.encounterId, sid, 0)).status).toBe(201);
    expect((await chunk(a, w.a.encounterId, sid, 1)).status).toBe(201);
    expect((await chunk(a, w.a.encounterId, sid, 1)).status).toBe(201); // retried
    const [row] =
      await s.patient`SELECT chunk_count, object_key, created_by FROM dk_ambient_scribe_sessions WHERE id = ${sid}`;
    expect(row).toMatchObject({ chunk_count: 2, created_by: w.a.doctorId });
    expect(await storage.list(AUDIO_ROOT)).toEqual([row?.object_key]);

    const res = await finish(a, w.a.encounterId, sid, [0, 1]);
    expect(res.status).toBe(200);
    const finishBody = (await res.json()) as {
      wiped: boolean;
      draft: { version: number; rx: { medications: { brand: string }[] } };
    };
    expect(finishBody.wiped).toBe(true);
    expect(finishBody.draft.version).toBe(1);
    expect(finishBody.draft.rx.medications[0]?.brand).toBe('Dolo 650');
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
    const [done] =
      await s.patient`SELECT extraction, wipe_reason, finished_at IS NOT NULL AS finished FROM dk_ambient_scribe_sessions WHERE id = ${sid}`;
    expect(done).toEqual({ extraction: 'done', wipe_reason: 'extracted', finished: true });
    const audit =
      await s.patient`SELECT actor_user_id, action, metadata FROM audit_logs WHERE entity_id = ${sid}`;
    expect(audit).toEqual([
      {
        actor_user_id: w.a.doctorId,
        action: 'scribe.audio_wiped',
        metadata: { reason: 'extracted', objects: 1, by: 'request' },
      },
    ]);
    const usage =
      await s.control`SELECT meter_key, used FROM usage_meters WHERE clinic_id = ${w.a.clinicId} AND dock_id = 'ambient-scribe' ORDER BY meter_key`;
    expect(usage.map((u) => u.meter_key)).toEqual(['audio_chunks', 'consults']);

    // On a fresh encounter without version 1, /finish persists ai_draft_rx via saveAiDraft.
    const freshEnc = randomUUID();
    await s.patient`INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status)
                    VALUES (${freshEnc}, ${w.a.clinicId}, ${w.a.patientId}, ${w.a.doctorId}, 2, 'in_consult')`;
    const freshSid = randomUUID();
    expect((await chunk(a, freshEnc, freshSid, 0)).status).toBe(201);
    expect((await finish(a, freshEnc, freshSid, [0])).status).toBe(200);
    const [savedRx] =
      await s.patient`SELECT version, status, ai_draft_rx IS NOT NULL AS has_ai_draft FROM prescriptions WHERE encounter_id = ${freshEnc} AND version = 1`;
    expect(savedRx).toEqual({ version: 1, status: 'draft', has_ai_draft: true });
  });

  it("another clinic can neither see, extend nor finish Clinic A's session", async () => {
    const a = as({ userId: w.a.doctorId, clinicId: w.a.clinicId });
    const b = as({ userId: w.b.doctorId, clinicId: w.b.clinicId });
    const sid = randomUUID();
    await chunk(a, w.a.encounterId, sid, 0);
    expect((await chunk(b, w.a.encounterId, sid, 1)).status).toBe(403); // A's encounter is invisible
    expect((await chunk(b, w.b.encounterId, sid, 1)).status).toBe(404); // A's session is invisible
    expect((await finish(b, w.b.encounterId, sid, [0])).status).toBe(404);
    const discard = await b.request(
      `/api/d/ambient-scribe/encounters/${w.b.encounterId}/sessions/${sid}`,
      { method: 'DELETE' },
    );
    expect(await discard.json()).toEqual({ wiped: true, objects: 0 });
    expect((await storage.list(AUDIO_ROOT)).length).toBe(1); // A's audio untouched by B
    const del = await a.request(
      `/api/d/ambient-scribe/encounters/${w.a.encounterId}/sessions/${sid}`,
      { method: 'DELETE' },
    );
    expect(await del.json()).toEqual({ wiped: true });
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('the cron sweeper audits as clinic_storage_sweeper with no user; clinic_app is refused', async () => {
    const a = as({ userId: w.a.doctorId, clinicId: w.a.clinicId });
    const sid = randomUUID();
    await chunk(a, w.a.encounterId, sid, 0);
    // A Finish that died after its marker: DB says finished, audio still there.
    await s.patient`UPDATE dk_ambient_scribe_sessions SET finished_at = now() WHERE id = ${sid}`;
    const t = Date.now();
    await storage.put(finishedMarkerKey(w.a.clinicId, sid, t), '');
    // The request path's role can't run the audit hook at all (the audio is still deleted).
    const viaApp = await runSweep({
      storage,
      audit: createSqlSweepAudit((id) => router.getClinicDb(id)),
      now: () => t + 4 * 60_000,
    });
    expect(viaApp).toMatchObject({ wiped: 1, auditErrors: 1 });
    expect(await storage.list(AUDIO_ROOT)).toEqual([finishedMarkerKey(w.a.clinicId, sid, t)]);
    const r = await runSweep({
      storage,
      audit: createSqlSweepAudit(() => Promise.resolve(sweeperDb.db)),
      now: () => t + 5 * 60_000,
    });
    expect(r).toMatchObject({ wiped: 0, auditErrors: 0, auditRefused: 0 });
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
    const audit =
      await s.patient`SELECT actor_user_id, metadata FROM audit_logs WHERE entity_id = ${sid}`;
    // objects: 0 because the clinic_app run above already deleted the audio; this run writes the audit.
    expect(audit).toEqual([
      { actor_user_id: null, metadata: { reason: 'sweeper_finished', objects: 0, by: 'sweeper' } },
    ]);
    void bundleKey;
  });

  it('refuses every role but owner and doctor', async () => {
    const sid = randomUUID();
    const ctx = { userId: w.a.doctorId, clinicId: w.a.clinicId };
    for (const role of ['receptionist', 'nurse'] as const) {
      const res = await chunk(as(ctx, role), w.a.encounterId, sid, 0);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'role_not_allowed' });
    }
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('refuses while the scribe gate is off, and 503s when the gate cannot be read', async () => {
    const a = as({ userId: w.a.doctorId, clinicId: w.a.clinicId });
    const sid = randomUUID();
    gateDown = true;
    const down = await chunk(a, w.a.encounterId, sid, 0);
    gateDown = false;
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ error: 'gate_unavailable' });
    await setScribeLive(w.a.clinicId, false);
    const off = await chunk(a, w.a.encounterId, sid, 0);
    expect(off.status).toBe(403);
    expect(await off.json()).toEqual({ error: 'scribe_not_live' });
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);

    // Switched off with a session open: what it held goes at once.
    await setScribeLive(w.a.clinicId, true);
    expect((await chunk(a, w.a.encounterId, sid, 0)).status).toBe(201);
    await setScribeLive(w.a.clinicId, false);
    const mid = await finish(a, w.a.encounterId, sid, [0]);
    expect(await mid.json()).toEqual({ error: 'scribe_not_live', wiped: true });
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
    const [row] =
      await s.patient`SELECT wipe_reason FROM dk_ambient_scribe_sessions WHERE id = ${sid}`;
    expect(row).toEqual({ wipe_reason: 'scribe_off' });
    await setScribeLive(w.a.clinicId, true);
  });

  it('a withdrawal mid-session stops the next upload, wipes the audio and audits it', async () => {
    const a = as({ userId: w.a.doctorId, clinicId: w.a.clinicId });
    for (const call of [
      (sid: string) => chunk(a, w.a.encounterId, sid, 1),
      (sid: string) => finish(a, w.a.encounterId, sid, [0]),
      (sid: string) => keepalive(a, w.a.encounterId, sid),
    ]) {
      const sid = randomUUID();
      expect((await chunk(a, w.a.encounterId, sid, 0)).status).toBe(201);
      await recordConsent(w.a, false);
      await recordConsent(w.a, true, 'whatsapp_rx'); // another purpose never counts
      const res = await call(sid);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'consent_required', wiped: true });
      expect(await storage.list(AUDIO_ROOT)).toEqual([]);
      const [row] =
        await s.patient`SELECT wipe_reason, discarded_at IS NOT NULL AS closed, chunk_count
                          FROM dk_ambient_scribe_sessions WHERE id = ${sid}`;
      expect(row).toEqual({ wipe_reason: 'consent_withdrawn', closed: true, chunk_count: 1 });
      const audit =
        await s.patient`SELECT actor_user_id, metadata FROM audit_logs WHERE entity_id = ${sid}`;
      expect(audit).toEqual([
        {
          actor_user_id: w.a.doctorId,
          metadata: { reason: 'consent_withdrawn', objects: 1, by: 'request' },
        },
      ]);

      // Nothing new can start until the patient agrees again.
      const next = randomUUID();
      expect((await chunk(a, w.a.encounterId, next, 0)).status).toBe(403);
      const started = await s.patient`SELECT 1 FROM dk_ambient_scribe_sessions WHERE id = ${next}`;
      expect(started).toHaveLength(0);
      await recordConsent(w.a, true);
    }
  });

  it('refuses a patient with no consent row, and reads consent per patient', async () => {
    const a = as({ userId: w.a.doctorId, clinicId: w.a.clinicId });
    const patientId = randomUUID();
    const enc = randomUUID();
    await s.patient`INSERT INTO patients (id, clinic_id, phone, full_name, age_years, sex)
                    VALUES (${patientId}, ${w.a.clinicId}, '+910000000001', 'Test Patient C', 40, 'other')`;
    await s.patient`INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status)
                    VALUES (${enc}, ${w.a.clinicId}, ${patientId}, ${w.a.doctorId}, 9, 'in_consult')`;
    const res = await chunk(a, enc, randomUUID(), 0);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'consent_required' });
    expect((await chunk(a, w.a.encounterId, randomUUID(), 0)).status).toBe(201);
  });

  it('refuses an agreement to an older notice until the patient is asked again', async () => {
    const a = as({ userId: w.a.doctorId, clinicId: w.a.clinicId });
    await s.patient`INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
      VALUES (${w.a.clinicId}, ${w.a.patientId}, 'ambient_recording', true, '2025-01-v1', 'en', ${w.a.ownerId})`;
    const res = await chunk(a, w.a.encounterId, randomUUID(), 0);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'consent_required' });
    await recordConsent(w.a, true);
    expect((await chunk(a, w.a.encounterId, randomUUID(), 0)).status).toBe(201);
  });

  it('readVoiceConsent returns the latest notice version, and a tie counts as a refusal', async () => {
    const ctx = { userId: w.a.doctorId, clinicId: w.a.clinicId };
    const read = (enc: string) => router.withClinic(ctx, (tx) => readVoiceConsent(tx, enc));
    expect(await read(w.a.encounterId)).toEqual({
      granted: true,
      noticeVersion: CONSENT_NOTICE_VERSION,
    });
    expect(await read(w.b.encounterId)).toBeNull(); // RLS hides clinic B
    await s.patient`INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by, recorded_at)
      SELECT ${w.a.clinicId}, ${w.a.patientId}, 'ambient_recording', g, 'tie', 'en', ${w.a.ownerId}, now() + interval '1 minute'
        FROM unnest(ARRAY[true, false, true]) AS g`;
    expect(await read(w.a.encounterId)).toEqual({ granted: false, noticeVersion: 'tie' });
  });
});
