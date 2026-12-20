import { asRole, attempt, buildWorld, openStack, refreshMirror, type World } from '@clinic-os/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/*
 * Cross-clinic isolation for every dk_ambient_scribe_* table (AGENTS A1.2), plus the sweeper's
 * SECURITY DEFINER audit hook. Same pattern as packages/db/test/docks.db.test.ts. Entitlements live
 * in the control plane (D-024) and reach the patient DB through the signed mirror refresh.
 */

const DOCK = 'ambient-scribe';
const SESSIONS = 'dk_ambient_scribe_sessions';
const CHUNKS = 'dk_ambient_scribe_chunks';
const s = openStack();
const owner = s.patient;
const app = s.patientApp;
let w: World;
const sessionA = randomUUID();
const sessionB = randomUUID();

beforeAll(async () => {
  w = await buildWorld(s);
  for (const [sid, c] of [
    [sessionA, w.a],
    [sessionB, w.b],
  ] as const) {
    await owner.unsafe(
      `INSERT INTO public.${SESSIONS} (id, clinic_id, encounter_id, created_by) VALUES ($1, $2, $3, $4)`,
      [sid, c.clinicId, c.encounterId, c.doctorId],
    );
    await owner.unsafe(`INSERT INTO public.${CHUNKS} (clinic_id, session_id, seq, bytes) VALUES ($1, $2, 0, 100)`, [
      c.clinicId,
      sid,
    ]);
  }
});

afterAll(async () => {
  await s.end();
});

const asA = () => ({ userId: w.a.ownerId, clinicId: w.a.clinicId });
const countAs = (ctx: { userId: string; clinicId: string }, table: string) =>
  asRole(app, ctx, async (q) => (await q.unsafe(`SELECT count(*)::int AS n FROM public.${table}`))[0]?.n);

const enable = async (on: boolean) => {
  for (const c of [w.a, w.b]) {
    await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                    VALUES (${c.clinicId}, ${DOCK}, ${on}, 'override')
                    ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = EXCLUDED.enabled`;
    await refreshMirror(s, c.clinicId);
  }
};

describe.each([SESSIONS, CHUNKS])('%s isolation', (table) => {
  it('has RLS forced and only the dock_isolation (+ migration_owner) policies', async () => {
    const [t] = await owner`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ${table}`;
    expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const policies = await owner<{ policyname: string }[]>`
      SELECT policyname FROM pg_policies WHERE tablename = ${table} ORDER BY policyname`;
    expect(policies.map((p) => p.policyname)).toEqual(['dock_isolation', 'migration_owner']);
  });

  it('is denied entirely while the clinic lacks the dock', async () => {
    await enable(false);
    expect(await countAs(asA(), table)).toBe(0);
  });
});

describe('ambient-scribe tables with the dock on', () => {
  beforeAll(async () => {
    await enable(true);
  });

  it('Clinic A sees and writes only its own sessions and chunks', async () => {
    const mine = randomUUID();
    const res = await asRole(app, asA(), async (q) => ({
      sessions: await q.unsafe(`SELECT clinic_id FROM public.${SESSIONS}`),
      chunks: await q.unsafe(`SELECT clinic_id FROM public.${CHUNKS}`),
      insOwn: await attempt(
        q,
        `INSERT INTO public.${SESSIONS} (id, clinic_id, encounter_id, created_by) VALUES ($1, $2, $3, $4)`,
        [mine, w.a.clinicId, w.a.encounterId, w.a.ownerId],
      ),
      insB: await attempt(
        q,
        `INSERT INTO public.${SESSIONS} (id, clinic_id, encounter_id, created_by) VALUES ($1, $2, $3, $4)`,
        [randomUUID(), w.b.clinicId, w.b.encounterId, w.a.ownerId],
      ),
      chunkIntoB: await attempt(q, `INSERT INTO public.${CHUNKS} (clinic_id, session_id, seq, bytes) VALUES ($1, $2, 5, 10)`, [
        w.b.clinicId,
        sessionB,
      ]),
      updB: await attempt(q, `UPDATE public.${SESSIONS} SET chunk_count = 99 WHERE clinic_id = $1`, [w.b.clinicId]),
      delB: await attempt(q, `DELETE FROM public.${CHUNKS} WHERE clinic_id = $1`, [w.b.clinicId]),
      moveToB: await attempt(q, `UPDATE public.${SESSIONS} SET clinic_id = $1 WHERE id = $2`, [w.b.clinicId, sessionA]),
    }));
    expect(res.sessions.length).toBeGreaterThan(0);
    expect(res.sessions.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);
    expect(res.chunks.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);
    expect(res.insOwn.ok).toBe(true);
    expect(res.insB.code).toBe('42501');
    expect(res.chunkIntoB.code).toBe('42501');
    expect(res.updB.count).toBe(0);
    expect(res.delB.count).toBe(0);
    expect(res.moveToB.code).toBe('42501');
    const [b] = await owner.unsafe(`SELECT chunk_count FROM public.${SESSIONS} WHERE id = $1`, [sessionB]);
    expect(b?.chunk_count).toBe(0);
  });

  it('a session must point at an encounter of the same clinic', async () => {
    const r = await asRole(app, asA(), (q) =>
      attempt(q, `INSERT INTO public.${SESSIONS} (id, clinic_id, encounter_id, created_by) VALUES ($1, $2, $3, $4)`, [
        randomUUID(),
        w.a.clinicId,
        w.b.encounterId,
        w.a.ownerId,
      ]),
    );
    expect(r.code).toBe('23503');
  });
});

describe('dk_ambient_scribe_record_sweep (the cron sweeper audit hook)', () => {
  const sweep = (clinic: string, session: string, reason = 'sweeper_finished', objects = 1) =>
    app.unsafe(`SELECT dk_ambient_scribe_record_sweep($1, $2, $3, $4) AS ok`, [clinic, session, reason, objects]);

  it('refuses a live recording, so nobody can fake an early wipe', async () => {
    const [r] = await sweep(w.a.clinicId, sessionA, 'orphan');
    expect(r?.ok).toBe(false);
    const [row] = await owner.unsafe(`SELECT wiped_at FROM public.${SESSIONS} WHERE id = $1`, [sessionA]);
    expect(row?.wiped_at).toBeNull();
  });

  it('marks a finished session wiped and writes an ids-only audit row with a system actor', async () => {
    await owner.unsafe(`UPDATE public.${SESSIONS} SET finished_at = now() WHERE id = $1`, [sessionA]);
    const [r] = await sweep(w.a.clinicId, sessionA);
    expect(r?.ok).toBe(true);
    const [row] = await owner.unsafe(`SELECT wipe_reason, wiped_at FROM public.${SESSIONS} WHERE id = $1`, [sessionA]);
    expect(row?.wipe_reason).toBe('sweeper_finished');
    const audit = await owner.unsafe(
      `SELECT clinic_id, actor_user_id, action, entity_type, metadata FROM audit_logs WHERE entity_id = $1`,
      [sessionA],
    );
    expect(audit).toEqual([
      {
        clinic_id: w.a.clinicId,
        actor_user_id: null,
        action: 'scribe.audio_wiped',
        entity_type: 'scribe_session',
        metadata: { reason: 'sweeper_finished', objects: 1, by: 'sweeper' },
      },
    ]);
  });

  it('idle sessions (no upload for 20 min) are due; wrong clinic or bad input is not', async () => {
    await owner.unsafe(`UPDATE public.${SESSIONS} SET last_chunk_at = now() - interval '21 minutes' WHERE id = $1`, [sessionB]);
    expect((await sweep(w.a.clinicId, sessionB, 'sweeper_idle'))[0]?.ok).toBe(false); // B's session, A's id
    expect((await sweep(w.b.clinicId, sessionB, 'sweeper_idle'))[0]?.ok).toBe(true);
    await expect(sweep(w.b.clinicId, sessionB, 'extracted')).rejects.toMatchObject({ code: '22023' });
    await expect(sweep(w.b.clinicId, sessionB, 'orphan', -1)).rejects.toMatchObject({ code: '22023' });
  });

  it('is executable by clinic_app only, and clinic_app still cannot write audit rows for others', async () => {
    const [acl] = await owner<{ public_exec: boolean; app_exec: boolean }[]>`
      SELECT has_function_privilege('public', 'dk_ambient_scribe_record_sweep(uuid, uuid, text, integer)', 'EXECUTE') AS public_exec,
             has_function_privilege('clinic_app', 'dk_ambient_scribe_record_sweep(uuid, uuid, text, integer)', 'EXECUTE') AS app_exec`;
    expect(acl).toEqual({ public_exec: false, app_exec: true });
    const r = await asRole(app, asA(), (q) =>
      attempt(q, `INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type) VALUES ($1, NULL, 'scribe.audio_wiped', 'x')`, [
        w.a.clinicId,
      ]),
    );
    expect(r.code).toBe('42501');
  });
});
