import { createDb, withClinic, type Tx } from '@clinic-os/db/client';
import { createClinicDbRouter, type ClinicDbRouter } from '@clinic-os/db/router';
import {
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  PATIENT_SWEEPER_URL,
  type ClinicWorld,
  type World,
} from '@clinic-os/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runStorageContract } from './contract';
import {
  createPostgresAudioSweeper,
  createPostgresStorage,
  PostgresStorageError,
  StorageCryptoError,
  StorageKeyError,
  StorageLimitError,
  type ObjectStorage,
} from './index';

/*
 * createPostgresStorage (T-029) on real Postgres 16 as clinic_app, through the real router:
 * the shared ObjectStorage contract on the shared patient DB and on a BYO patient DB, then
 * encryption at rest, RLS by clinic, the real DELETE behind the 5-minute audio wipe, and caps.
 * Synthetic data only.
 */

const s = openStack();
const control = createDb(CONTROL_APP_URL, { max: 2 });
/** The cron sweeper's own login (clinic_storage_sweeper) on the shared patient DB. */
const sweeperDb = createDb(PATIENT_SWEEPER_URL, { max: 1 });
let router: ClinicDbRouter;
/** a and b both in the shared patient DB. */
let shared: World;
/** b in the BYO patient DB. */
let byo: World;

beforeAll(async () => {
  shared = await buildWorld(s);
  byo = await buildWorld(s, { b: 'byo' });
  router = createClinicDbRouter({
    control: control.db,
    defaultPatientDatabaseUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    poolSize: 2,
  });
});
afterAll(async () => {
  await router.close();
  await Promise.all([s.end(), control.sql.end(), sweeperDb.sql.end()]);
});

const ctx = (c: ClinicWorld) => ({ userId: c.doctorId, clinicId: c.clinicId });
const storageFor = (
  c: ClinicWorld,
  extra: { maxClinicBytes?: number; maxClinicAudioBytes?: number; key?: string } = {},
) =>
  createPostgresStorage({
    clinicId: c.clinicId,
    run: <T>(fn: (tx: Tx) => Promise<T>) => router.withClinic(ctx(c), fn),
    encryptionKey: extra.key ?? DEV_CLINIC_DB_ENCRYPTION_KEY,
    ...(extra.maxClinicBytes === undefined ? {} : { maxClinicBytes: extra.maxClinicBytes }),
    ...(extra.maxClinicAudioBytes === undefined
      ? {}
      : { maxClinicAudioBytes: extra.maxClinicAudioBytes }),
  });

/** Empties a clinic's storage as the migration owner (world.ts seeds one row per table). */
async function wipe(c: ClinicWorld): Promise<void> {
  const o = s.owner(c.target);
  await o`DELETE FROM storage_objects WHERE clinic_id = ${c.clinicId}`;
  await o`DELETE FROM storage_transient WHERE clinic_id = ${c.clinicId}`;
}

/** Raw rows as the owner: what is actually on disk. */
async function rawRows(c: ClinicWorld, key: string) {
  const o = s.owner(c.target);
  return o<{ table: string; size: number; ciphertext: Buffer }[]>`
    SELECT 'storage_objects' AS table, size, ciphertext FROM storage_objects
     WHERE clinic_id = ${c.clinicId} AND key = ${key}
    UNION ALL
    SELECT 'storage_transient', size, ciphertext FROM storage_transient
     WHERE clinic_id = ${c.clinicId} AND key = ${key}`;
}

describe('ObjectStorage contract: postgres (shared patient DB)', () => {
  beforeEach(() => wipe(shared.a));
  runStorageContract(() => ({
    storage: storageFor(shared.a),
    prefix: `clinics/${shared.a.clinicId}`,
  }));
});

describe('ObjectStorage contract: postgres (BYO patient DB)', () => {
  beforeEach(() => wipe(byo.b));
  runStorageContract(() => ({ storage: storageFor(byo.b), prefix: `clinics/${byo.b.clinicId}` }));
});

describe('postgres storage specifics', () => {
  let a: ObjectStorage;
  let pa: string;
  beforeEach(async () => {
    await wipe(shared.a);
    a = storageFor(shared.a);
    pa = `clinics/${shared.a.clinicId}`;
  });

  it('stores only AES-256-GCM ciphertext: no plaintext bytes at rest', async () => {
    const marker = 'SYNTHETIC-MARKER-0123456789';
    await a.put(`${pa}/rx/1.pdf`, marker.repeat(4), { contentType: 'application/pdf' });
    const [row] = await rawRows(shared.a, `${pa}/rx/1.pdf`);
    expect(row?.table).toBe('storage_objects');
    expect(row?.size).toBe(marker.length * 4);
    expect(row?.ciphertext.length).toBe(marker.length * 4 + 29);
    expect(row?.ciphertext.toString('latin1')).not.toContain('SYNTHETIC');
    expect(row?.ciphertext[0]).toBe(1);
  });

  it('routes raw audio to storage_transient and everything else to storage_objects', async () => {
    await a.put(`${pa}/audio/enc-1.webm`, 'a', { contentType: 'audio/webm' });
    await a.put(`${pa}/signatures/doc.png`, 'b', { contentType: 'image/png' });
    const t020 = `scribe-audio/${shared.a.clinicId}/00000000-0000-4000-8000-00000000c001/a-0001766300000.bin`;
    await a.put(t020, 'c');
    expect((await rawRows(shared.a, t020))[0]?.table).toBe('storage_transient');
    expect((await rawRows(shared.a, `${pa}/audio/enc-1.webm`))[0]?.table).toBe('storage_transient');
    expect((await rawRows(shared.a, `${pa}/signatures/doc.png`))[0]?.table).toBe('storage_objects');
  });

  it('a 60-minute scribe-audio bundle (~11 MB) fits; 5 MB still caps other files', async () => {
    const bundle = `scribe-audio/${shared.a.clinicId}/00000000-0000-4000-8000-00000000e001/a-0001766300000.bin`;
    const body = new Uint8Array(11 * 1024 * 1024).map((_, i) => i % 251);
    await expect(a.put(bundle, body)).resolves.toMatchObject({ size: body.length });
    const got = await a.get(bundle);
    expect(got?.size).toBe(body.length);
    expect(got?.body[12345]).toBe(12345 % 251);
    await a.delete(bundle);
    expect(await rawRows(shared.a, bundle)).toHaveLength(0);
    await expect(a.put(`${pa}/rx/big.pdf`, new Uint8Array(6 * 1024 * 1024))).rejects.toBeInstanceOf(
      StorageLimitError,
    );
  });

  it('5-minute audio wipe: delete() removes the row and its ciphertext for real', async () => {
    const key = `${pa}/audio/enc-2.webm`;
    await a.put(key, new Uint8Array(4096).fill(3), { contentType: 'audio/webm' });
    expect(await rawRows(shared.a, key)).toHaveLength(1);
    await a.delete(key);
    // Not hidden, not flagged, not moved: the owner (who bypasses nothing but RLS) sees no row.
    expect(await rawRows(shared.a, key)).toHaveLength(0);
    expect(await a.get(key)).toBeNull();
    expect(await a.list(`${pa}/audio/`)).toEqual([]);
    // A retried wipe is not an error.
    await expect(a.delete(key)).resolves.toBeUndefined();
  });

  it('RLS: a request scoped to clinic A cannot read, list, write or delete clinic B objects', async () => {
    const b = shared.b;
    const pb = `clinics/${b.clinicId}`;
    // world.ts gave B one object per table. An adapter for B's id, run inside A's scope:
    const bInsideA = createPostgresStorage({
      clinicId: b.clinicId,
      run: <T>(fn: (tx: Tx) => Promise<T>) => router.withClinic(ctx(shared.a), fn),
      encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    });
    expect(await bInsideA.head(`${pb}/rx/test.bin`)).toBeNull();
    expect(await bInsideA.get(`${pb}/audio/test.bin`)).toBeNull();
    expect(await bInsideA.list('')).toEqual([]);
    await bInsideA.delete(`${pb}/rx/test.bin`);
    expect(await rawRows(b, `${pb}/rx/test.bin`)).toHaveLength(1);
    const err = await bInsideA.put(`${pb}/rx/intruder.pdf`, 'x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PostgresStorageError);
    expect((err as PostgresStorageError).sqlState).toBe('42501');
    expect(await rawRows(b, `${pb}/rx/intruder.pdf`)).toHaveLength(0);
    // And A's own listing never shows B's keys.
    await a.put(`${pa}/rx/mine.pdf`, 'x');
    expect(await a.list('')).toEqual([`${pa}/rx/mine.pdf`]);
  });

  it('RLS: a non-member gets nothing (direct withClinic with an outsider id)', async () => {
    const outsider = createPostgresStorage({
      clinicId: shared.a.clinicId,
      run: <T>(fn: (tx: Tx) => Promise<T>) =>
        withClinic(
          s.orm('patientApp'),
          { userId: shared.outsiderId, clinicId: shared.a.clinicId },
          fn,
        ),
      encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    });
    await a.put(`${pa}/rx/secret.pdf`, 'x');
    expect(await outsider.get(`${pa}/rx/secret.pdf`)).toBeNull();
    await expect(outsider.put(`${pa}/rx/new.pdf`, 'x')).rejects.toMatchObject({
      sqlState: '42501',
    });
  });

  it('a row copied to another key, or read with another key, fails to decrypt', async () => {
    await a.put(`${pa}/rx/1.pdf`, 'one', { contentType: 'application/pdf' });
    await a.put(`${pa}/rx/2.pdf`, 'two', { contentType: 'application/pdf' });
    const o = s.owner(shared.a.target);
    await o`UPDATE storage_objects SET ciphertext = (
              SELECT ciphertext FROM storage_objects WHERE clinic_id = ${shared.a.clinicId} AND key = ${`${pa}/rx/1.pdf`})
            WHERE clinic_id = ${shared.a.clinicId} AND key = ${`${pa}/rx/2.pdf`}`;
    await expect(a.get(`${pa}/rx/2.pdf`)).rejects.toBeInstanceOf(StorageCryptoError);
    const otherKey = btoa(String.fromCharCode(...new Uint8Array(32).fill(0x5a)));
    await expect(
      storageFor(shared.a, { key: otherKey }).get(`${pa}/rx/1.pdf`),
    ).rejects.toBeInstanceOf(StorageCryptoError);
  });

  it('per-clinic quotas: durable and audio counted apart, an overwrite only counts once', async () => {
    const q = storageFor(shared.a, { maxClinicBytes: 10, maxClinicAudioBytes: 8 });
    await q.put(`${pa}/rx/a`, new Uint8Array(4));
    // Audio has its own quota: 8 bytes of audio don't eat into the 10-byte file quota…
    await q.put(`${pa}/audio/b`, new Uint8Array(8));
    await q.put(`${pa}/rx/b`, new Uint8Array(4));
    // …and the audio quota is enforced on its own.
    const audioErr = await q
      .put(
        `scribe-audio/${shared.a.clinicId}/00000000-0000-4000-8000-00000000d001/a.bin`,
        new Uint8Array(1),
      )
      .catch((e: unknown) => e);
    expect((audioErr as StorageLimitError).code).toBe('clinic_quota_exceeded');
    const err = await q.put(`${pa}/rx/c`, new Uint8Array(3)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageLimitError);
    expect((err as StorageLimitError).code).toBe('clinic_quota_exceeded');
    expect(await rawRows(shared.a, `${pa}/rx/c`)).toHaveLength(0);
    await expect(q.put(`${pa}/rx/a`, new Uint8Array(6))).resolves.toMatchObject({ size: 6 });
    await expect(q.put(`${pa}/rx/a`, new Uint8Array(7))).rejects.toBeInstanceOf(StorageLimitError);
    // Another clinic's usage doesn't count against A (B starts empty here).
    await wipe(shared.b);
    await storageFor(shared.b, { maxClinicBytes: 10 }).put(
      `clinics/${shared.b.clinicId}/rx/z`,
      new Uint8Array(10),
    );
  });

  it('the database refuses plaintext, wrong prefixes and audio in the durable table', async () => {
    const o = s.owner(shared.a.target);
    const id = shared.a.clinicId;
    const bad: [string, string, unknown[]][] = [
      [
        'storage_objects_ciphertext',
        'storage_objects',
        [`clinics/${id}/rx/p`, 3, Buffer.from('abc')],
      ],
      [
        'storage_objects_key_shape',
        'storage_objects',
        [
          `clinics/${shared.b.clinicId}/rx/p`,
          0,
          Buffer.from([1, ...new Array<number>(28).fill(0)]),
        ],
      ],
      [
        'storage_objects_not_audio',
        'storage_objects',
        [`clinics/${id}/audio/p`, 0, Buffer.from([1, ...new Array<number>(28).fill(0)])],
      ],
      [
        'storage_transient_audio_only',
        'storage_transient',
        [`clinics/${id}/rx/p`, 0, Buffer.from([1, ...new Array<number>(28).fill(0)])],
      ],
    ];
    for (const [constraint, table, [key, size, ct]] of bad) {
      const err = await o
        .unsafe(
          `INSERT INTO ${table} (clinic_id, key, content_type, size, ciphertext) VALUES ($1, $2, 'x/y', $3, $4)`,
          [id, key, size, ct] as never[],
        )
        .catch((e: unknown) => e);
      expect((err as { constraint_name?: string }).constraint_name, constraint).toBe(constraint);
    }
  });
});

describe('5-minute audio wipe across clinics: createPostgresAudioSweeper (clinic_storage_sweeper)', () => {
  const sweeper = createPostgresAudioSweeper({
    run: <T>(fn: (tx: Tx) => Promise<T>) => sweeperDb.db.transaction(fn),
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
  });
  const T0 = '0001766300000000';
  const sessionA = '00000000-0000-4000-8000-00000000a001';
  const sessionB = '00000000-0000-4000-8000-00000000b001';
  const root = (c: ClinicWorld, session: string) => `scribe-audio/${c.clinicId}/${session}/`;

  beforeEach(async () => {
    await wipe(shared.a);
    await wipe(shared.b);
    // Recording as each clinic, in its own request scope: T-020's key layout.
    for (const [c, session] of [
      [shared.a, sessionA],
      [shared.b, sessionB],
    ] as const) {
      const st = storageFor(c);
      await st.put(`${root(c, session)}a-${T0.slice(3)}.bin`, new Uint8Array(2048).fill(7), {
        contentType: 'application/octet-stream',
      });
      await st.put(`${root(c, session)}m-finished-${T0.slice(3)}`, '');
    }
  });

  it("lists every clinic's raw audio and deletes it for real, markers last (T-020 flow)", async () => {
    const keys = await sweeper.list('scribe-audio/');
    expect(keys).toEqual(
      [
        `${root(shared.a, sessionA)}a-${T0.slice(3)}.bin`,
        `${root(shared.a, sessionA)}m-finished-${T0.slice(3)}`,
        `${root(shared.b, sessionB)}a-${T0.slice(3)}.bin`,
        `${root(shared.b, sessionB)}m-finished-${T0.slice(3)}`,
      ].sort(),
    );
    expect(await sweeper.head(keys[0] ?? '')).toMatchObject({ size: 2048 });
    // What runSweep does once a session is due: audio first, then the markers.
    for (const k of keys.filter((k) => k.endsWith('.bin'))) await sweeper.delete(k);
    for (const k of keys.filter((k) => !k.endsWith('.bin'))) await sweeper.delete(k);
    expect(await sweeper.list('scribe-audio/')).toEqual([]);
    for (const c of [shared.a, shared.b]) {
      const left = await s.owner(c.target)`
        SELECT count(*)::int AS n FROM storage_transient WHERE clinic_id = ${c.clinicId}`;
      expect(left[0]?.n).toBe(0);
    }
  });

  it('writes an encrypted swept marker that the clinic itself can read back', async () => {
    const marker = `${root(shared.a, sessionA)}m-swept-${T0.slice(3)}`;
    await sweeper.put(marker, '', { contentType: 'application/octet-stream' });
    await sweeper.put(marker, '', { contentType: 'application/octet-stream' }); // overwrite
    expect(await storageFor(shared.a).get(marker)).toMatchObject({ size: 0 });
    expect((await rawRows(shared.a, marker))[0]?.table).toBe('storage_transient');
  });

  it('cannot read audio bodies, durable files or any other table', async () => {
    await expect(
      sweeper.get(`${root(shared.a, sessionA)}a-${T0.slice(3)}.bin`),
    ).rejects.toBeInstanceOf(PostgresStorageError);
    // Its list scope stays on raw-audio roots: no '' and no clinic root.
    for (const wide of ['', 'clinics/', `clinics/${shared.a.clinicId}/`, 'scribe']) {
      await expect(sweeper.list(wide), wide).rejects.toBeInstanceOf(StorageKeyError);
    }
    await expect(sweeper.list(`clinics/${shared.a.clinicId}/audio/`)).resolves.toEqual([]);
    for (const q of [
      'SELECT ciphertext FROM storage_transient LIMIT 1',
      'SELECT count(*) FROM storage_objects',
      'SELECT count(*) FROM patients',
      'SELECT count(*) FROM prescriptions',
    ]) {
      const err = await sweeperDb.sql.unsafe(q).catch((e: unknown) => e);
      expect((err as { code?: string }).code, q).toBe('42501');
    }
    const [role] = await s.patient<
      { rolsuper: boolean; rolbypassrls: boolean; member_of: number }[]
    >`
      SELECT r.rolsuper, r.rolbypassrls,
             (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS member_of
        FROM pg_roles r WHERE r.rolname = 'clinic_storage_sweeper'`;
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false, member_of: 0 });
    const tables = await s.patient<{ table_name: string }[]>`
      SELECT DISTINCT table_name FROM information_schema.column_privileges
       WHERE grantee = 'clinic_storage_sweeper' ORDER BY table_name`;
    expect(tables.map((t) => t.table_name)).toEqual(['storage_transient']);
  });
});
