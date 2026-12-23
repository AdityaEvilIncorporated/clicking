import { createClinicDbRouter, type ClinicDbRouter } from '@clinic-os/db/router';
import {
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthRouteVariables } from './auth-routes';
import { registerPatientRoutes } from './patient-routes';

/*
 * T-099: patient search and the paged list over a whole clinic, through the real routes, the
 * clinic router and RLS as clinic_app. All patients are made up.
 */
const BULK = 20_000;
const s = openStack();
let w: World;
let router: ClinicDbRouter;

type Listed = {
  id: string;
  full_name: string;
  phone: string;
  family_count: number;
  last_visit_at: string | null;
};

function client(clinic: { clinicId: string; ownerId: string }) {
  const app = new Hono<{ Variables: AuthRouteVariables }>();
  app.use('*', async (c, next) => {
    c.set('dbs', { clinicDb: router } as unknown as NonNullable<AuthRouteVariables['dbs']>);
    c.set('session', {
      user: { id: clinic.ownerId },
      activeClinicId: clinic.clinicId,
      activeRole: 'owner',
    } as unknown as NonNullable<AuthRouteVariables['session']>);
    await next();
  });
  registerPatientRoutes(app);
  return {
    async search(q: string): Promise<Listed[]> {
      const res = await app.request('/api/patients/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ q }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { patients: Listed[] }).patients;
    },
    async page(query = '') {
      const res = await app.request(`/api/patients${query}`);
      const body = (await res.json()) as { patients: Listed[]; next_cursor: string | null };
      return { status: res.status, ...body };
    },
  };
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
const names = (rows: Listed[]) => rows.map((r) => r.full_name);

/** Older than every bulk patient, so the old "newest 200" search never saw them. */
async function addOldPatient(clinicId: string, name: string, phone: string, abha?: string) {
  const [row] = await s.patient<{ id: string }[]>`
    INSERT INTO patients (clinic_id, phone, full_name, abha_number, created_at)
    VALUES (${clinicId}, ${phone}, ${name}, ${abha ?? null}, now() - interval '5 years')
    RETURNING id`;
  if (!row) throw new Error('no patient');
  return row.id;
}

beforeAll(async () => {
  w = await buildWorld(s);
  router = createClinicDbRouter({
    control: s.orm('controlApp'),
    defaultPatientDatabaseUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
  });
  await s.patient`
    INSERT INTO patients (clinic_id, phone, full_name, created_at)
    SELECT ${w.a.clinicId}, '+9170' || lpad(n::text, 8, '0'), 'Bulk Person ' || n,
           now() - interval '1 year' + n * interval '1 minute'
      FROM generate_series(1, ${BULK}::int) AS n`;
  await s.patient`
    INSERT INTO encounters (clinic_id, patient_id, token_number, status, created_at)
    SELECT clinic_id, id, 1, 'cancelled', created_at FROM patients
     WHERE clinic_id = ${w.a.clinicId} AND full_name LIKE 'Bulk %'`;
  await s.patient`ANALYZE patients, encounters`;
});
afterAll(async () => {
  await router.close();
  // Other test files share these databases: don't leave 20,000 rows behind.
  await s.patient`DELETE FROM encounters WHERE clinic_id = ${w.a.clinicId} AND patient_id <> ${w.a.patientId}`;
  await s.patient`DELETE FROM patients WHERE clinic_id = ${w.a.clinicId} AND id <> ${w.a.patientId}`;
  await s.end();
});

describe('patient search over the whole clinic (T-099)', () => {
  it('finds an old patient by part of a name, phone or ABHA number', async () => {
    const id = await addOldPatient(
      w.a.clinicId,
      'Zubeda Oldrecord',
      '+919812345670',
      '12-3456-7890-1234',
    );
    const a = client(w.a);
    for (const q of [
      'oldrec',
      'ZUBEDA  oldrecord',
      '+919812345670',
      '98123 45670',
      '098123-45670',
      '45670',
      '12-3456-7890-1234',
      '34567890',
    ]) {
      expect(ids(await a.search(q)), q).toContain(id);
    }
  });

  it('puts the best match first', async () => {
    const phone = '+919812300001';
    for (const name of ['Mirasha Qtest', 'Qtest Asharani', 'Asharani Qtest', 'Asharani']) {
      await addOldPatient(w.a.clinicId, name, phone);
    }
    const a = client(w.a);
    expect(names(await a.search('asharani'))).toEqual([
      'Asharani',
      'Asharani Qtest',
      'Qtest Asharani',
    ]);
    expect(names(await a.search('asha')).slice(-1)).toEqual(['Mirasha Qtest']);
    const family = await a.search('9812300001');
    expect(family).toHaveLength(4);
    expect(family.map((p) => p.family_count)).toEqual([4, 4, 4, 4]);
  });

  it('returns at most 50, with the last visit filled in', async () => {
    const found = await client(w.a).search('bulk person');
    expect(found).toHaveLength(50);
    expect(found.every((p) => p.last_visit_at !== null)).toBe(true);
  });

  it('treats special characters as plain text', async () => {
    const percent = await addOldPatient(w.a.clinicId, 'Fifty% Sample', '+919812300002');
    const underscore = await addOldPatient(w.a.clinicId, 'Under_score Sample', '+919812300003');
    const backslash = await addOldPatient(w.a.clinicId, 'Back\\slash Sample', '+919812300004');
    const quote = await addOldPatient(w.a.clinicId, "D'Sample", '+919812300005');
    const a = client(w.a);
    expect(ids(await a.search('%'))).toEqual([percent]);
    expect(ids(await a.search('_'))).toEqual([underscore]);
    expect(ids(await a.search('\\'))).toEqual([backslash]);
    expect(ids(await a.search("d'sam"))).toEqual([quote]);
    for (const q of ['b%k', 'bul_', '()', '+', '-', '']) {
      expect(await a.search(q), q).toEqual([]);
    }
  });

  it("never returns or counts another clinic's patients", async () => {
    const shared = '+919812300006';
    const mine = await addOldPatient(w.a.clinicId, 'Isolated Sample', shared);
    const theirs = await addOldPatient(w.b.clinicId, 'Isolated Sample', shared);
    for (const q of ['isolated sample', shared]) {
      const a = await client(w.a).search(q);
      expect(ids(a)).toEqual([mine]);
      expect(a[0]?.family_count).toBe(1);
      expect(ids(await client(w.b).search(q))).toEqual([theirs]);
    }
    expect(await client(w.b).search('bulk person')).toEqual([]);
  });

  it('answers within 200 ms with 20,000 patients', async () => {
    const a = client(w.a);
    await a.search('warm up');
    for (const q of ['person 77', 'bulk person', '7000012', 'no such person']) {
      const times: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const start = performance.now();
        await a.search(q);
        times.push(performance.now() - start);
      }
      const median = times.sort((x, y) => x - y)[2] ?? Infinity;
      expect(median, q).toBeLessThan(200);
    }
  });
});

describe('patient list pages (T-099)', () => {
  it('walks every patient once, newest first', async () => {
    const b = client(w.b);
    // Same creation time on purpose: the id breaks the tie across page edges.
    await s.patient`
      INSERT INTO patients (clinic_id, phone, full_name, created_at)
      SELECT ${w.b.clinicId}, '+917100000000', 'Paged ' || n, '2026-01-01T00:00:00.123456Z'
        FROM generate_series(1, 7) AS n`;
    const [total] = await s.patient<{ n: number }[]>`
      SELECT count(*)::int AS n FROM patients WHERE clinic_id = ${w.b.clinicId}`;
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
      const page = await b.page(`?limit=3${query}`);
      expect(page.status).toBe(200);
      expect(page.patients.length).toBeLessThanOrEqual(3);
      seen.push(...ids(page.patients));
      cursor = page.next_cursor;
      pages += 1;
    } while (cursor && pages < 20);
    expect(seen).toHaveLength(total?.n ?? -1);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('loads 200 by default and refuses a bad page request', async () => {
    const a = client(w.a);
    const first = await a.page();
    expect(first.patients).toHaveLength(200);
    expect(first.next_cursor).not.toBeNull();
    for (const query of ['?limit=0', '?limit=201', '?limit=x', '?cursor=nope', '?cursor=2026~x']) {
      expect((await a.page(query)).status, query).toBe(400);
    }
  });
});
