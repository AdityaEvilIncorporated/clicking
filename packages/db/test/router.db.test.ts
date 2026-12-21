import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, withClinic, type DbHandle } from '../src/client';
import { encryptPatientDbUrl } from '../src/crypto';
import { createClinicDbRouter, ClinicDbError, type ClinicDbRouter } from '../src/router';
import { patients } from '../src/schema';
import { BYO_APP_URL, CONTROL_APP_URL, PATIENT_APP_URL } from './env';
import { buildWorld, DEV_CLINIC_DB_ENCRYPTION_KEY, openStack, testKeys, type World } from './world';

/*
 * getClinicDb(clinicId) (D-024, T-018): Clinic A lives in the shared patient DB, Clinic B in its
 * own (BYO) patient DB with an encrypted URL. Two clinics on different patient DBs never mix
 * data; the router caches pools in a bounded LRU and closes evicted ones; the per-request check
 * refuses non-members and refreshes stale mirrors.
 */

const s = openStack();
const control = createDb(CONTROL_APP_URL, { max: 2 });
let w: World;
let router: ClinicDbRouter;
const opened: { url: string; handle: DbHandle; ended: boolean }[] = [];

const connect = (url: string): DbHandle => {
  const handle = createDb(url, { max: 1 });
  const entry = { url, handle, ended: false };
  const end = handle.sql.end.bind(handle.sql);
  handle.sql.end = ((o?: { timeout?: number }) => {
    entry.ended = true;
    return end(o);
  }) as typeof handle.sql.end;
  opened.push(entry);
  return handle;
};

beforeAll(async () => {
  w = await buildWorld(s, { b: 'byo' });
  router = createClinicDbRouter({
    control: control.db,
    defaultPatientDatabaseUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    connect,
  });
});
afterAll(async () => {
  await router.close();
  await Promise.all([s.end(), control.sql.end()]);
});

const ctxA = () => ({ userId: w.a.doctorId, clinicId: w.a.clinicId });
const ctxB = () => ({ userId: w.b.doctorId, clinicId: w.b.clinicId });

describe('getClinicDb', () => {
  it('routes A to the shared patient DB and B to its BYO DB (decrypted URL)', async () => {
    const dbA = await router.getClinicDb(w.a.clinicId);
    const dbB = await router.getClinicDb(w.b.clinicId);
    expect(dbA).not.toBe(dbB);
    const name = async (db: typeof dbA) =>
      ((await db.execute<{ d: string }>(sql`SELECT current_database() AS d`))[0] as { d: string })
        .d;
    expect(await name(dbA)).toBe('clinic_os_test_patient');
    expect(await name(dbB)).toBe('clinic_os_test_byo');
    expect(opened.map((o) => o.url).sort()).toEqual([BYO_APP_URL, PATIENT_APP_URL].sort());
  });

  it('works with withClinic(); two clinics on different patient DBs never mix data', async () => {
    const rowsA = await withClinic(await router.getClinicDb(w.a.clinicId), ctxA(), (tx) =>
      tx.select({ id: patients.id, clinic_id: patients.clinic_id }).from(patients),
    );
    const rowsB = await withClinic(await router.getClinicDb(w.b.clinicId), ctxB(), (tx) =>
      tx.select({ id: patients.id, clinic_id: patients.clinic_id }).from(patients),
    );
    expect(rowsA.length).toBeGreaterThan(0);
    expect(rowsB.length).toBeGreaterThan(0);
    expect(new Set(rowsA.map((r) => r.clinic_id))).toEqual(new Set([w.a.clinicId]));
    expect(new Set(rowsB.map((r) => r.clinic_id))).toEqual(new Set([w.b.clinicId]));
    // B's patient does not exist at all in the shared DB, nor A's in the BYO DB.
    const [inShared] =
      await s.patient`SELECT count(*)::int AS n FROM patients WHERE clinic_id = ${w.b.clinicId}`;
    const [inByo] =
      await s.byo`SELECT count(*)::int AS n FROM patients WHERE clinic_id = ${w.a.clinicId}`;
    expect(inShared?.n).toBe(0);
    expect(inByo?.n).toBe(0);
    // Pointing A's context at B's DB (or B's at A's) gives nothing: A isn't registered there.
    const cross = await withClinic(await router.getClinicDb(w.b.clinicId), ctxA(), (tx) =>
      tx.select().from(patients),
    );
    expect(cross).toHaveLength(0);
  });

  it("a write through the router lands only in the clinic's own DB", async () => {
    await router.withClinic(ctxB(), (tx) =>
      tx
        .insert(patients)
        .values({ clinic_id: w.b.clinicId, phone: '+919000022222', full_name: 'Test BYO Walk-in' }),
    );
    const [byo] =
      await s.byo`SELECT count(*)::int AS n FROM patients WHERE full_name = 'Test BYO Walk-in'`;
    const [shared] =
      await s.patient`SELECT count(*)::int AS n FROM patients WHERE full_name = 'Test BYO Walk-in'`;
    expect(byo?.n).toBe(1);
    expect(shared?.n).toBe(0);
    // And B can't write a row claiming to be A into its own DB.
    await expect(
      router.withClinic(ctxB(), (tx) =>
        tx
          .insert(patients)
          .values({ clinic_id: w.a.clinicId, phone: '+919000022223', full_name: 'Test Intruder' }),
      ),
    ).rejects.toThrow();
  });

  it('unknown clinic and malformed ids fail with codes, never a URL', async () => {
    await expect(router.getClinicDb('00000000-0000-4000-8000-00000000dead')).rejects.toMatchObject({
      code: 'clinic_not_found',
    });
    await expect(router.getClinicDb('not-a-uuid')).rejects.toBeInstanceOf(ClinicDbError);
  });

  it('a tampered or swapped ciphertext fails closed', async () => {
    const enc = await encryptPatientDbUrl(await testKeys(), w.a.clinicId, BYO_APP_URL);
    // A's ciphertext copied onto B's row: the AAD binds it to A, so B can't use it.
    await s.control`UPDATE clinics SET patient_db_url_enc = ${enc} WHERE id = ${w.b.clinicId}`;
    const fresh = createClinicDbRouter({
      control: control.db,
      defaultPatientDatabaseUrl: PATIENT_APP_URL,
      encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    });
    try {
      await expect(fresh.getClinicDb(w.b.clinicId)).rejects.toThrow(/failed authentication/);
    } finally {
      await fresh.close();
      const good = await encryptPatientDbUrl(await testKeys(), w.b.clinicId, BYO_APP_URL);
      await s.control`UPDATE clinics SET patient_db_url_enc = ${good} WHERE id = ${w.b.clinicId}`;
    }
  });
});

describe('bounded LRU of pools', () => {
  it('keeps at most maxPools open and closes the evicted one', async () => {
    const local: { url: string; ended: boolean }[] = [];
    const lru = createClinicDbRouter({
      control: control.db,
      defaultPatientDatabaseUrl: PATIENT_APP_URL,
      encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
      maxPools: 1,
      connect: (url) => {
        const h = connect(url);
        const e = opened[opened.length - 1];
        if (e) local.push(e);
        return h;
      },
    });
    try {
      await lru.getClinicDb(w.a.clinicId); // shared
      expect(lru.size).toBe(1);
      await lru.getClinicDb(w.b.clinicId); // BYO evicts shared
      expect(lru.size).toBe(1);
      expect(local.map((e) => [e.url === PATIENT_APP_URL, e.ended])).toEqual([
        [true, true],
        [false, false],
      ]);
      // Still usable after the eviction: A reconnects.
      const db = await lru.getClinicDb(w.a.clinicId);
      expect((await db.execute(sql`SELECT 1 AS one`)).length).toBe(1);
      expect(local).toHaveLength(3);
    } finally {
      await lru.close();
    }
    expect(local.every((e) => e.ended)).toBe(true);
  });

  it('clinics on the same patient DB share one pool', async () => {
    const r = createClinicDbRouter({
      control: control.db,
      defaultPatientDatabaseUrl: PATIENT_APP_URL,
      encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    });
    try {
      const w2 = await buildWorld(s);
      await r.getClinicDb(w2.a.clinicId);
      await r.getClinicDb(w2.b.clinicId);
      expect(r.size).toBe(1);
    } finally {
      await r.close();
    }
  });
});

describe('per-request freshness check (router.withClinic)', () => {
  it('refuses a user who is not an active member in the control plane, even if the mirror is stale', async () => {
    // Remove A's doctor in the control plane WITHOUT refreshing the patient mirror.
    await s.control`UPDATE clinic_memberships SET active = false WHERE clinic_id = ${w.a.clinicId} AND user_id = ${w.a.doctorId}`;
    try {
      await expect(
        router.withClinic(ctxA(), (tx) => tx.select().from(patients)),
      ).rejects.toMatchObject({
        code: 'not_a_member',
      });
      // A forged context (member of B, asking for A) is refused the same way.
      await expect(
        router.withClinic({ userId: w.b.ownerId, clinicId: w.a.clinicId }, (tx) =>
          tx.select().from(patients),
        ),
      ).rejects.toMatchObject({ code: 'not_a_member' });
    } finally {
      await s.control`UPDATE clinic_memberships SET active = true WHERE clinic_id = ${w.a.clinicId} AND user_id = ${w.a.doctorId}`;
    }
  });

  it('refreshes a stale mirror before the query (dock switched on in the control plane)', async () => {
    const dk = async () =>
      router.withClinic(
        { userId: w.a.ownerId, clinicId: w.a.clinicId },
        async (tx) =>
          (
            await tx.execute<{ v: boolean }>(
              sql`SELECT app.has_dock(${w.a.clinicId}::uuid, 'billing') AS v`,
            )
          )[0]?.v,
      );
    expect(await dk()).toBe(false);
    await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source) VALUES (${w.a.clinicId}, 'billing', true, 'override')`;
    // No explicit refresh: the router sees the version moved and refreshes first.
    expect(await dk()).toBe(true);
    const [v] =
      await s.patient`SELECT version FROM clinic_mirror WHERE clinic_id = ${w.a.clinicId}`;
    const [c] =
      await s.control`SELECT version FROM clinic_sync_state WHERE clinic_id = ${w.a.clinicId}`;
    expect(Number(v?.version)).toBe(Number(c?.version));
  });

  it('registers a brand-new clinic in its patient DB on the first request', async () => {
    const before = await s.patient`SELECT 1 FROM clinic_mirror WHERE clinic_id = ${w.a.clinicId}`;
    expect(before).toHaveLength(1);
    // A clinic with no mirror row yet (created straight in the control plane).
    const { makeClinic } = await import('./world');
    const c = await makeClinic(s, 'N', 3);
    await s.patient`DELETE FROM clinic_docks_cache WHERE clinic_id = ${c.clinicId}`;
    await s.control`UPDATE clinic_memberships SET active = active WHERE clinic_id = ${c.clinicId}`;
    const n = await router.withClinic(
      { userId: c.ownerId, clinicId: c.clinicId },
      async (tx) =>
        (await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM patients`))[0]?.n,
    );
    expect(n).toBeGreaterThan(0);
    const docks =
      await s.patient`SELECT dock_id FROM clinic_docks_cache WHERE clinic_id = ${c.clinicId}`;
    expect(docks.length).toBeGreaterThan(0);
  });

  it('sync worker connection (clinic_sync) can route too, without a user context', async () => {
    const syncRouter = createClinicDbRouter({
      control: s.orm('sync'),
      defaultPatientDatabaseUrl: PATIENT_APP_URL,
      encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    });
    try {
      const db = await syncRouter.getClinicDb(w.b.clinicId);
      const [r] = await db.execute<{ d: string }>(sql`SELECT current_database() AS d`);
      expect(r?.d).toBe('clinic_os_test_byo');
    } finally {
      await syncRouter.close();
    }
  });
});
