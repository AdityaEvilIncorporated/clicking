import {
  asRole,
  attempt,
  buildWorld,
  openStack,
  refreshMirror,
  type World,
} from '@clinic-os/db/testing';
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
    await owner.unsafe(
      `INSERT INTO public.${CHUNKS} (clinic_id, session_id, seq, bytes) VALUES ($1, $2, 0, 100)`,
      [c.clinicId, sid],
    );
  }
});

afterAll(async () => {
  await s.end();
});

const asA = () => ({ userId: w.a.ownerId, clinicId: w.a.clinicId });
const countAs = (ctx: { userId: string; clinicId: string }, table: string) =>
  asRole(
    app,
    ctx,
    async (q) => (await q.unsafe(`SELECT count(*)::int AS n FROM public.${table}`))[0]?.n,
  );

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
    const [t] =
      await owner`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ${table}`;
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
      chunkIntoB: await attempt(
        q,
        `INSERT INTO public.${CHUNKS} (clinic_id, session_id, seq, bytes) VALUES ($1, $2, 5, 10)`,
        [w.b.clinicId, sessionB],
      ),
      updB: await attempt(
        q,
        `UPDATE public.${SESSIONS} SET chunk_count = 99 WHERE clinic_id = $1`,
        [w.b.clinicId],
      ),
      delB: await attempt(q, `DELETE FROM public.${CHUNKS} WHERE clinic_id = $1`, [w.b.clinicId]),
      moveToB: await attempt(q, `UPDATE public.${SESSIONS} SET clinic_id = $1 WHERE id = $2`, [
        w.b.clinicId,
        sessionA,
      ]),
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
    const [b] = await owner.unsafe(`SELECT chunk_count FROM public.${SESSIONS} WHERE id = $1`, [
      sessionB,
    ]);
    expect(b?.chunk_count).toBe(0);
  });

  it('a session must point at an encounter of the same clinic', async () => {
    const r = await asRole(app, asA(), (q) =>
      attempt(
        q,
        `INSERT INTO public.${SESSIONS} (id, clinic_id, encounter_id, created_by) VALUES ($1, $2, $3, $4)`,
        [randomUUID(), w.a.clinicId, w.b.encounterId, w.a.ownerId],
      ),
    );
    expect(r.code).toBe('23503');
  });
});

describe('dk_ambient_scribe_record_sweep (the cron sweeper audit hook)', () => {
  const sweeper = s.storageSweeper;
  const SQL = `SELECT dk_ambient_scribe_record_sweep($1, $2, $3, $4) AS ok`;
  const sweep = (clinic: string, session: string, reason = 'sweeper_finished', objects = 1) =>
    sweeper.unsafe(SQL, [clinic, session, reason, objects]);
  const rowOf = async (sid: string) =>
    (
      await owner.unsafe(
        `SELECT wiped_at, wipe_reason, finished_at, last_seen_at FROM public.${SESSIONS} WHERE id = $1`,
        [sid],
      )
    )[0];
  const auditCount = async (sid: string) =>
    (await owner.unsafe(`SELECT count(*)::int AS n FROM audit_logs WHERE entity_id = $1`, [sid]))[0]
      ?.n;

  it('only the cron role clinic_storage_sweeper may execute it: not clinic_app, not PUBLIC', async () => {
    const [acl] = await owner<{ public_exec: boolean; app_exec: boolean; sweeper_exec: boolean }[]>`
      SELECT has_function_privilege('public', 'dk_ambient_scribe_record_sweep(uuid, uuid, text, integer)', 'EXECUTE') AS public_exec,
             has_function_privilege('clinic_app', 'dk_ambient_scribe_record_sweep(uuid, uuid, text, integer)', 'EXECUTE') AS app_exec,
             has_function_privilege('clinic_storage_sweeper', 'dk_ambient_scribe_record_sweep(uuid, uuid, text, integer)', 'EXECUTE') AS sweeper_exec`;
    expect(acl).toEqual({ public_exec: false, app_exec: false, sweeper_exec: true });
  });

  it('the sweeper role is narrow: no superuser/BYPASSRLS, member of nothing, no clinical or audit tables', async () => {
    const [r] = await owner`
      SELECT rolsuper, rolbypassrls, rolcreaterole,
             (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS member_of
        FROM pg_roles r WHERE rolname = 'clinic_storage_sweeper'`;
    expect(r).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false, member_of: 0 });
    for (const sqlText of [
      `SELECT count(*) FROM public.${SESSIONS}`,
      `SELECT count(*) FROM public.encounters`,
      `SELECT count(*) FROM audit_logs`,
      `SELECT ciphertext FROM storage_transient LIMIT 1`,
      `INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type) VALUES ('${w.b.clinicId}', NULL, 'x', 'x')`,
    ]) {
      await expect(sweeper.unsafe(sqlText)).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('its storage_transient INSERT only takes empty swept markers, never audio', async () => {
    const sid = randomUUID();
    const ins = (key: string, size: number) =>
      sweeper.unsafe(
        `INSERT INTO storage_transient (clinic_id, key, content_type, size, ciphertext)
         VALUES ($1, $2, 'application/octet-stream', $3, decode('01' || repeat('00', 28 + $3::int), 'hex'))`,
        [w.a.clinicId, key, size],
      );
    const base = `scribe-audio/${w.a.clinicId}/${sid}/`;
    await expect(ins(`${base}a-1766300000000.bin`, 4)).rejects.toMatchObject({ code: '42501' });
    await expect(ins(`${base}m-swept-1766300000000`, 4)).rejects.toMatchObject({ code: '42501' });
    await expect(
      ins(`scribe-audio/${w.b.clinicId}/${sid}/m-swept-1766300000000`, 0),
    ).rejects.toMatchObject({ code: '42501' });
    await ins(`${base}m-swept-1766300000000`, 0);
    await owner.unsafe(`DELETE FROM storage_transient WHERE key = $1`, [
      `${base}m-swept-1766300000000`,
    ]);
  });

  it("clinic A (request path, clinic_app) can't sweep clinic B's due session; B's row is unchanged", async () => {
    await owner.unsafe(`UPDATE public.${SESSIONS} SET finished_at = now() WHERE id = $1`, [
      sessionB,
    ]);
    const before = await rowOf(sessionB);
    const r = await asRole(app, asA(), (q) =>
      attempt(q, SQL, [w.b.clinicId, sessionB, 'sweeper_finished', 1]),
    );
    expect(r.code).toBe('42501');
    // Even with the sweeper role, a caller carrying clinic A's context is refused for clinic B.
    const r2 = await asRole(sweeper, asA(), (q) =>
      attempt(q, SQL, [w.b.clinicId, sessionB, 'sweeper_finished', 1]),
    );
    expect(r2.code).toBe('42501');
    expect(await rowOf(sessionB)).toEqual(before);
    expect(before?.wiped_at).toBeNull();
    expect(await auditCount(sessionB)).toBe(0);
    await owner.unsafe(`UPDATE public.${SESSIONS} SET finished_at = NULL WHERE id = $1`, [
      sessionB,
    ]);
  });

  it('refuses a live recording, so nobody can fake an early wipe', async () => {
    const [r] = await sweep(w.a.clinicId, sessionA, 'orphan');
    expect(r?.ok).toBe(false);
    expect((await rowOf(sessionA))?.wiped_at).toBeNull();
  });

  it('marks a finished session wiped and writes an ids-only audit row with a system actor', async () => {
    await owner.unsafe(`UPDATE public.${SESSIONS} SET finished_at = now() WHERE id = $1`, [
      sessionA,
    ]);
    const [r] = await sweep(w.a.clinicId, sessionA);
    expect(r?.ok).toBe(true);
    expect((await rowOf(sessionA))?.wipe_reason).toBe('sweeper_finished');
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

  it('silent sessions (no chunk or keepalive for 3.5 min) are due; wrong clinic or bad input is not', async () => {
    await owner.unsafe(
      `UPDATE public.${SESSIONS} SET last_seen_at = now() - interval '200 seconds' WHERE id = $1`,
      [sessionB],
    );
    expect((await sweep(w.b.clinicId, sessionB, 'sweeper_idle'))[0]?.ok).toBe(false); // keepalive 200 s ago: alive
    await owner.unsafe(
      `UPDATE public.${SESSIONS} SET last_seen_at = now() - interval '211 seconds' WHERE id = $1`,
      [sessionB],
    );
    expect((await sweep(w.a.clinicId, sessionB, 'sweeper_idle'))[0]?.ok).toBe(false); // B's session, A's id
    expect((await sweep(w.b.clinicId, sessionB, 'sweeper_idle'))[0]?.ok).toBe(true);
    await expect(sweep(w.b.clinicId, sessionB, 'extracted')).rejects.toMatchObject({
      code: '22023',
    });
    await expect(sweep(w.b.clinicId, sessionB, 'orphan', -1)).rejects.toMatchObject({
      code: '22023',
    });
  });

  it('a session open for over 90 min is due even with fresh keepalives', async () => {
    const sid = randomUUID();
    await owner.unsafe(
      `INSERT INTO public.${SESSIONS} (id, clinic_id, encounter_id, created_by, started_at)
       VALUES ($1, $2, $3, $4, now() - interval '91 minutes')`,
      [sid, w.a.clinicId, w.a.encounterId, w.a.doctorId],
    );
    expect((await sweep(w.a.clinicId, sid, 'sweeper_idle'))[0]?.ok).toBe(true);
  });

  it('clinic_app still cannot write audit rows for others directly', async () => {
    const r = await asRole(app, asA(), (q) =>
      attempt(
        q,
        `INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type) VALUES ($1, NULL, 'scribe.audio_wiped', 'x')`,
        [w.a.clinicId],
      ),
    );
    expect(r.code).toBe('42501');
  });
});
