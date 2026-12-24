import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importClinicDbKeys, signMirrorPayload } from '../src/crypto';
import {
  applyMirrorSnapshot,
  syncPendingClinics,
  takeMirrorSnapshot,
  type MirrorSnapshot,
} from '../src/mirror';
import {
  asRole,
  attempt,
  buildWorld,
  openStack,
  refreshMirror,
  testKeys,
  type World,
} from './world';

/*
 * The control-plane → patient-DB mirrors (D-024, T-018): version bumps in the same transaction as
 * the change, the sync queue, the signed refresh (tamper, wrong key, replay), and the two RLS
 * outcomes the task names: removed member → no rows; dock off → no dk_ rows (docks.db.test.ts).
 */

const s = openStack();
const syncDb = s.orm('sync');
const patientAppDb = s.orm('patientApp');
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
});
afterAll(async () => {
  await s.end();
});

const version = async (clinicId: string) =>
  Number(
    (
      await s.control<
        { v: string }[]
      >`SELECT version AS v FROM clinic_sync_state WHERE clinic_id = ${clinicId}`
    )[0]?.v,
  );
const countPatients = (userId: string, clinicId: string) =>
  asRole(
    s.patientApp,
    { userId, clinicId },
    async (q) => (await q`SELECT count(*)::int AS n FROM patients`)[0]?.n,
  );

describe('control plane: version bumps in the same transaction as the change', () => {
  it('membership, override, subscription and deal changes each bump the clinic; a template does not', async () => {
    let v = await version(w.a.clinicId);
    const bumped = async () => {
      const now = await version(w.a.clinicId);
      expect(now).toBeGreaterThan(v);
      v = now;
    };
    await s.control`UPDATE clinic_memberships SET active = active WHERE clinic_id = ${w.a.clinicId}`;
    await bumped();
    await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source) VALUES (${w.a.clinicId}, 'appointments', true, 'override')`;
    await bumped();
    await s.control`UPDATE clinic_subscriptions SET status = status WHERE clinic_id = ${w.a.clinicId}`;
    await bumped();
    await s.control`UPDATE plan_docks SET meter_limits = meter_limits WHERE plan_id = ${w.planId} AND dock_id = 'reception-queue'`;
    expect(await version(w.a.clinicId)).toBe(v);
    await s.control`UPDATE clinic_deals SET name = name WHERE clinic_id = ${w.a.clinicId}`;
    await bumped();
    // A rolled-back change bumps nothing.
    await s.control
      .begin(async (q) => {
        await q`DELETE FROM clinic_dock_overrides WHERE clinic_id = ${w.a.clinicId} AND dock_id = 'appointments'`;
        throw new Error('rollback');
      })
      .catch(() => undefined);
    expect(await version(w.a.clinicId)).toBe(v);
  });

  it('the snapshot carries docks (with expiry) and active members only: ids and roles, no PHI', async () => {
    const snap = await takeMirrorSnapshot(syncDb, w.a.clinicId);
    expect(snap).not.toBeNull();
    expect(Object.keys(snap ?? {}).sort()).toEqual(
      ['clinic_id', 'docks', 'members', 'refresh_after', 'snapshot_at', 'v', 'version'].sort(),
    );
    expect(snap?.members.map((m) => m.user_id).sort()).toEqual([w.a.doctorId, w.a.ownerId].sort());
    for (const m of snap?.members ?? []) expect(Object.keys(m).sort()).toEqual(['role', 'user_id']);
    expect(snap?.docks.map((d) => d.dock_id)).toContain('reception-queue');
  });

  it('clinic_app gets the snapshot of its current clinic only', async () => {
    const appDb = s.orm('controlApp');
    expect(
      await takeMirrorSnapshot(appDb, w.a.clinicId, {
        userId: w.a.ownerId,
        clinicId: w.a.clinicId,
      }),
    ).not.toBeNull();
    expect(
      await takeMirrorSnapshot(appDb, w.b.clinicId, {
        userId: w.a.ownerId,
        clinicId: w.b.clinicId,
      }),
    ).toBeNull();
  });
});

describe('patient DB: signed refresh', () => {
  const freshSnapshot = async (): Promise<MirrorSnapshot> => {
    const snap = await takeMirrorSnapshot(syncDb, w.a.clinicId);
    if (!snap) throw new Error('no snapshot');
    return snap;
  };

  it('refuses a tampered payload, a wrong key and a missing signature', async () => {
    const snap = await freshSnapshot();
    const keys = await testKeys();
    const payload = JSON.stringify(snap);
    const sig = await signMirrorPayload(keys, payload);
    const forged = JSON.stringify({
      ...snap,
      version: snap.version + 100,
      members: [...snap.members, { user_id: w.outsiderId, role: 'owner' }],
    });
    const otherKeys = await importClinicDbKeys(Buffer.alloc(32, 7).toString('base64'));
    const wrongKeySig = await signMirrorPayload(otherKeys, forged);
    for (const [label, p, sg] of [
      ['tampered payload, original signature', forged, sig],
      ['signed with another key', forged, wrongKeySig],
      ['no signature', forged, ''],
    ] as const) {
      const r = await s.patientApp.begin((q) =>
        attempt(q, 'SELECT app.apply_clinic_mirror($1, $2)', [p, sg]),
      );
      expect(r.code, label).toBe('42501');
    }
    // The outsider never became a member.
    expect(await countPatients(w.outsiderId, w.a.clinicId)).toBe(0);
  });

  it('refuses to go back: an older (replayed) snapshot is a no-op', async () => {
    const old = await freshSnapshot();
    await s.control`UPDATE clinic_memberships SET active = false WHERE clinic_id = ${w.a.clinicId} AND user_id = ${w.a.doctorId}`;
    try {
      expect(await refreshMirror(s, w.a.clinicId)).toBe(true);
      expect(await countPatients(w.a.doctorId, w.a.clinicId)).toBe(0);
      // Replaying the snapshot from before the removal must not bring the doctor back.
      expect(await applyMirrorSnapshot(patientAppDb, await testKeys(), old)).toBe(false);
      expect(await countPatients(w.a.doctorId, w.a.clinicId)).toBe(0);
    } finally {
      await s.control`UPDATE clinic_memberships SET active = true WHERE clinic_id = ${w.a.clinicId} AND user_id = ${w.a.doctorId}`;
      await refreshMirror(s, w.a.clinicId);
    }
    expect(await countPatients(w.a.doctorId, w.a.clinicId)).toBeGreaterThan(0);
  });

  it('removed member in the control plane → no rows in the patient DB after the refresh', async () => {
    expect(await countPatients(w.b.doctorId, w.b.clinicId)).toBeGreaterThan(0);
    await s.control`DELETE FROM clinic_memberships WHERE clinic_id = ${w.b.clinicId} AND user_id = ${w.b.doctorId}`;
    await refreshMirror(s, w.b.clinicId);
    expect(await countPatients(w.b.doctorId, w.b.clinicId)).toBe(0);
    const ins = await asRole(s.patientApp, { userId: w.b.doctorId, clinicId: w.b.clinicId }, (q) =>
      attempt(
        q,
        `INSERT INTO patients (clinic_id, phone, full_name) VALUES ($1, '+919000012345', 'Test X')`,
        [w.b.clinicId],
      ),
    );
    expect(ins.code).toBe('42501');
    // The owner of B still sees B.
    expect(await countPatients(w.b.ownerId, w.b.clinicId)).toBeGreaterThan(0);
  });
});

describe('sync worker (clinic_sync) drains the control-plane queue', () => {
  it('claims due clinics, refreshes their patient DB and marks them synced; failures back off', async () => {
    const keys = await testKeys();
    const userId = randomUUID();
    await s.control`INSERT INTO users (id, email, full_name) VALUES (${userId}, ${`n-${userId}@example.test`}, 'Test Nurse')`;
    await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role) VALUES (${w.a.clinicId}, ${userId}, 'nurse')`;
    expect(await countPatients(userId, w.a.clinicId)).toBe(0); // not synced yet

    // A clinic whose patient DB is unreachable fails and backs off without blocking the batch.
    const brokenId = w.b.clinicId;
    await s.control`UPDATE clinic_memberships SET active = active WHERE clinic_id = ${brokenId}`;

    // Drain until our clinics are done (other test files' clinics may also be due).
    let tries = 0;
    let res: Awaited<ReturnType<typeof syncPendingClinics>>;
    do {
      res = await syncPendingClinics({
        control: syncDb,
        keys,
        patientDb: async (id) => {
          if (id === brokenId)
            throw Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' });
          return patientAppDb;
        },
      });
      tries += 1;
    } while (res.claimed > 0 && res.synced > 0 && tries < 20);

    expect(await countPatients(userId, w.a.clinicId)).toBeGreaterThan(0);
    const [a] =
      await s.control`SELECT version = synced_version AS done FROM clinic_sync_state WHERE clinic_id = ${w.a.clinicId}`;
    expect(a?.done).toBe(true);
    const [b] = await s.control<
      { pending: boolean; attempts: number; last_error: string; later: boolean }[]
    >`
      SELECT synced_version < version AS pending, attempts, last_error, next_attempt_at > now() AS later
        FROM clinic_sync_state WHERE clinic_id = ${brokenId}`;
    expect(b).toEqual({
      pending: true,
      attempts: 1,
      last_error: 'Error:ECONNREFUSED',
      later: true,
    });
  });

  it('clinic_sync can read the queue and snapshots, and nothing clinical or auth-related', async () => {
    for (const stmt of [
      'SELECT * FROM users',
      'SELECT * FROM sessions',
      'SELECT * FROM clinic_memberships',
      'UPDATE clinic_sync_state SET version = version + 1',
      `INSERT INTO clinic_memberships (clinic_id, user_id, role) VALUES ('${w.a.clinicId}', gen_random_uuid(), 'owner')`,
    ]) {
      const r = await s.sync.begin((q) => attempt(q, stmt));
      expect(r.code, stmt).toBe('42501');
    }
  });
});
