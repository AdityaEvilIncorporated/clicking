import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, inOneMessage, planRead, readTogether, withClinic, type Tx } from '../src/client';
import { clinicRouteQuery, createClinicDbRouter } from '../src/router';
import { salts } from '../src/schema';
import { CONTROL_APP_URL, ownerUrl, PATIENT_APP_URL } from './env';
import { buildWorld, DEV_CLINIC_DB_ENCRYPTION_KEY, openStack, type World } from './world';

/* Fewer messages to the database (T-117), with the same rules as one transaction per read. */
const s = openStack();
// One connection each, so that a setting that outlived its message would show.
const patient = createDb(PATIENT_APP_URL, { max: 1 });
const control = createDb(CONTROL_APP_URL, { max: 1 });
let w: World;
const ctxA = () => ({ userId: w.a.doctorId, clinicId: w.a.clinicId });

beforeAll(async () => {
  w = await buildWorld(s);
});
afterAll(() => Promise.all([s.end(), patient.sql.end(), control.sql.end()]));

const clinicsSeen = sql`SELECT DISTINCT clinic_id FROM patients`;

describe('readTogether', () => {
  it('sees the own clinic only, and leaves no setting behind', async () => {
    const [seen, again] = await readTogether(patient.db, ctxA(), [clinicsSeen, clinicsSeen]);
    expect(seen).toEqual([{ clinic_id: w.a.clinicId }]);
    expect(again).toEqual(seen);
    expect(await patient.db.execute(clinicsSeen)).toHaveLength(0);
    const [left] = await patient.db.execute(
      sql`SELECT current_setting('app.clinic_id', true) AS clinic, current_setting('app.user_id', true) AS person`,
    );
    expect([left?.clinic || null, left?.person || null]).toEqual([null, null]);
  });

  it('shows nothing for a clinic the user is not in, or without a clinic', async () => {
    const forged = { userId: w.b.doctorId, clinicId: w.a.clinicId };
    expect(await readTogether(patient.db, forged, [clinicsSeen])).toEqual([[]]);
    const none = { userId: w.a.doctorId, clinicId: null };
    expect(await readTogether(patient.db, none, [clinicsSeen])).toEqual([[]]);
    const text = { userId: w.a.doctorId, clinicId: "x', true); SELECT 1 --" };
    await expect(readTogether(patient.db, text, [clinicsSeen])).rejects.toThrow(/must be a uuid/);
  });

  it('fails as a whole, and the connection stays usable without the settings', async () => {
    await expect(
      readTogether(patient.db, ctxA(), [clinicsSeen, sql`SELECT 1 / 0`]),
    ).rejects.toThrow();
    expect(await patient.db.execute(clinicsSeen)).toHaveLength(0);
  });

  it('writes in one message are all or nothing', async () => {
    const note = "it's a \\ test";
    const flag = (tx: Tx, key: string) =>
      tx.execute(sql`INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type)
                     VALUES (${w.a.clinicId}::uuid, ${w.a.doctorId}::uuid, ${`test.${key}`}, ${note})`);
    const count = async () =>
      (
        await s.patient`SELECT 1 FROM audit_logs WHERE clinic_id = ${w.a.clinicId} AND entity_type = ${note}`
      ).length;
    const db = inOneMessage(patient.db);
    await withClinic(db, ctxA(), async (tx) => {
      await flag(tx, 'one');
      await flag(tx, 'two');
    });
    expect(await count()).toBe(2);
    await expect(
      withClinic(db, ctxA(), async (tx) => {
        await flag(tx, 'three');
        await tx.execute(sql`SELECT 1 / 0`);
      }),
    ).rejects.toThrow();
    expect(await count()).toBe(2);
  });

  it('planRead gives the function its own rows, and refuses when they do not fit', async () => {
    const read = async (tx: Tx) => {
      const [a] = await tx.execute(sql`SELECT 1 AS n`);
      const [b] = await tx.execute(sql`SELECT 2 AS n`);
      return Number(a?.n ?? 0) * 10 + Number(b?.n ?? 0);
    };
    const plan = await planRead(read);
    expect(await plan.finish(await readTogether(patient.db, ctxA(), plan.queries))).toBe(12);
    await expect(plan.finish([[{ n: 1 }]])).rejects.toThrow(/more queries/);
  });
});

describe('a router for one call', () => {
  const router = createClinicDbRouter({
    control: control.db,
    defaultPatientDatabaseUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
  });
  afterAll(() => router.close());
  const seen = (tx: Tx) => tx.execute(clinicsSeen);
  const member = (active: boolean) =>
    s.control`UPDATE clinic_memberships SET active = ${active}
               WHERE clinic_id = ${w.a.clinicId} AND user_id = ${w.a.doctorId}`;

  it('refuses a removed member in the next call, and in this one after ensureFresh', async () => {
    const call = router.forCall();
    expect(await call.withClinic(ctxA(), seen)).toHaveLength(1);
    await member(false);
    try {
      await expect(call.ensureFresh(ctxA())).rejects.toMatchObject({ code: 'not_a_member' });
      await expect(call.withClinic(ctxA(), seen)).rejects.toMatchObject({ code: 'not_a_member' });
      await expect(router.forCall().withClinic(ctxA(), seen)).rejects.toMatchObject({
        code: 'not_a_member',
      });
    } finally {
      await member(true);
    }
    expect(await call.withClinic(ctxA(), seen)).toHaveLength(1);
  });

  it('refuses a stranger whose route was handed over', async () => {
    const ctx = { userId: w.b.doctorId, clinicId: w.a.clinicId };
    const [rows] = await readTogether(control.db, ctx, [clinicRouteQuery(ctx.clinicId)]);
    const call = router.forCall();
    call.know(ctx, rows?.[0]);
    await expect(call.withClinic(ctx, seen)).rejects.toMatchObject({ code: 'not_a_member' });
  });

  it('updates an old mirror before the work starts, and runs the work once', async () => {
    await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                    VALUES (${w.a.clinicId}, 'billing', true, 'override')`;
    let runs = 0;
    const [row] = await router.forCall().withClinic(ctxA(), (tx) => {
      runs += 1;
      return tx.execute(sql`SELECT app.has_dock(${w.a.clinicId}::uuid, 'billing') AS on`);
    });
    expect(row?.on).toBe(true);
    expect(runs).toBe(1);
  });
});

describe('array types without asking the database for them', () => {
  it('reads every array type as postgres.js does when it asks', async () => {
    const query = `SELECT
      ARRAY['a','b "c"','d\\e','',',{}'] AS text, '{}'::text[] AS none, ARRAY[['a','b'],['c','d']] AS nested,
      ARRAY[1,-2] AS int4, ARRAY[1,2]::int2[] AS int2, ARRAY[9007199254740993]::int8[] AS int8,
      ARRAY[1.5]::float8[] AS float8, ARRAY[1.5]::float4[] AS float4, ARRAY[true,false] AS bool,
      ARRAY['x']::varchar[] AS varchar, ARRAY['x']::name[] AS name, ARRAY[5]::oid[] AS oid,
      ARRAY['00000000-0000-4000-8000-000000000001']::uuid[] AS uuid,
      ARRAY['{"a":"b"}']::jsonb[] AS jsonb, ARRAY['[1]']::json[] AS json, NULL::text[] AS nothing`;
    const asking = postgres(ownerUrl('patient'), { max: 1 });
    try {
      const [expected] = await asking.unsafe(query);
      const [got] = await patient.sql.unsafe(query);
      expect({ ...got }).toEqual({ ...expected });
      expect(got?.text).toEqual(['a', 'b "c"', 'd\\e', '', ',{}']);
    } finally {
      await asking.end();
    }
  });

  it('reads an empty item as null, and an array that does not start at 1', async () => {
    const [row] = await patient.sql.unsafe(
      `SELECT ARRAY['a', NULL, 'NULL'] AS t, '[0:1]={1,2}'::int[] AS n`,
    );
    expect({ ...row }).toEqual({ t: ['a', null, 'NULL'], n: [1, 2] });
  });

  it('writes arrays as values and through the schema', async () => {
    const words = ['a', 'b "c"', 'd\\e', '', ',{}'];
    const params = [words, [1, 2]] as never[];
    const [raw] = await patient.sql.unsafe('SELECT $1::text[] AS t, $2::int[] AS n', params);
    expect({ ...raw }).toEqual({ t: words, n: [1, 2] });
    const owner = createDb(ownerUrl('patient'), { max: 1 });
    try {
      const name = `testsalt ${w.a.clinicId}`;
      await owner.db.insert(salts).values({ name, drug_classes: words, source: 'sample' });
      const rows = await owner.db
        .select()
        .from(salts)
        .where(sql`name = ${name}`);
      expect(rows[0]?.drug_classes).toEqual(words);
      await owner.db.delete(salts).where(sql`name = ${name}`);
    } finally {
      await owner.sql.end();
    }
  });
});
