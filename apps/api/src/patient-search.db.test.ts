import { createClinicDbRouter, type ClinicDbRouter } from '@clinic-os/db/router';
import {
  buildWorld,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { api as receptionApi } from '@clinic-os/dock-reception-queue/api';
import { createDbEntitlements, createDockRouter, type DockEnv } from '@clinic-os/dock-sdk/server';
import { realtimeFromEnv } from '@clinic-os/station/realtime';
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
    async addToQueue(patientId: string, body: unknown = {}) {
      const res = await app.request(`/api/patients/${patientId}/queue`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { encounter: { id: string; token_number: number } }).encounter;
    },
    async page(query = '') {
      const res = await app.request(`/api/patients${query}`);
      const body = (await res.json()) as { patients: Listed[]; next_cursor: string | null };
      return { status: res.status, ...body };
    },
  };
}

/** The front desk dock's own search, as the same signed-in owner. */
async function frontDesk(
  clinic: { clinicId: string; ownerId: string },
  q: unknown,
  method: 'POST' | 'GET' = 'POST',
) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId: clinic.clinicId, userId: clinic.ownerId });
    c.set('role', 'owner');
    c.set('db', s.orm('patientApp'));
    await next();
  });
  app.route('/d', createDockRouter(receptionApi, createDbEntitlements(s.orm('controlApp'))));
  const res =
    method === 'GET'
      ? await app.request(`/d/patients/search?q=${encodeURIComponent(String(q))}`)
      : await app.request('/d/patients/search', {
          method,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ q }),
        });
  const body = (await res.json()) as { patients?: Listed[] };
  return { status: res.status, patients: body.patients ?? [] };
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
const median = (xs: number[]) =>
  [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)] ?? Infinity;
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

  it('gives the front desk the same patients in the same order', async () => {
    await addOldPatient(w.a.clinicId, 'Frontdesk Same%_', '+919812300007', '99-1111-2222-3333');
    const a = client(w.a);
    for (const q of ['frontdesk', '%_', '9812300007', '99111122', 'person 77', 'bulk', 'zz-none']) {
      const directory = ids(await a.search(q));
      const desk = await frontDesk(w.a, q);
      expect(desk.status).toBe(200);
      expect(ids(desk.patients), q).toEqual(directory);
      expect(ids((await frontDesk(w.a, q, 'GET')).patients), q).toEqual(directory);
    }
    expect((await frontDesk(w.b, 'frontdesk')).patients).toEqual([]);
    expect((await frontDesk(w.a, 5)).status).toBe(400);
    expect((await frontDesk(w.a, 'x'.repeat(121))).status).toBe(400);
  });

  it('answers within 200 ms with 20,000 patients', async () => {
    const a = client(w.a);
    await a.search('warm up');
    for (const q of ['person 77', 'bulk person', '7000012', 'no such person']) {
      const times: number[] = [];
      const deskTimes: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const start = performance.now();
        await a.search(q);
        times.push(performance.now() - start);
        const deskStart = performance.now();
        await frontDesk(w.a, q);
        deskTimes.push(performance.now() - deskStart);
      }
      expect(median(times), q).toBeLessThan(200);
      expect(median(deskTimes), `front desk: ${q}`).toBeLessThan(200);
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

describe('add to queue from the directory (T-099)', () => {
  it("records the database's token everywhere and refreshes open screens", async () => {
    // An old visit with a high number: the route used to count on from it.
    await s.patient`
      INSERT INTO encounters (clinic_id, patient_id, token_number, status, created_at)
      VALUES (${w.b.clinicId}, ${w.b.patientId}, 900, 'cancelled', now() - interval '3 days')`;
    const live = await realtimeFromEnv(undefined).subscribe(w.b.clinicId);
    const updates = live[Symbol.asyncIterator]();
    const encounter = await client(w.b).addToQueue(w.b.patientId, { doctor_id: w.b.doctorId });
    expect(encounter.token_number).toBeLessThan(900);
    expect((await updates.next()).value).toMatchObject({ type: 'queue.updated', payload: {} });
    await updates.return?.();

    const [event] = await s.patient`
      SELECT payload FROM event_outbox WHERE idempotency_key = ${`encounter-created-${encounter.id}`}`;
    expect(event?.payload).toEqual({
      encounter_id: encounter.id,
      patient_id: w.b.patientId,
      doctor_id: w.b.doctorId,
      token_number: encounter.token_number,
    });
    const [audit] = await s.patient`
      SELECT metadata FROM audit_logs WHERE entity_id = ${encounter.id}`;
    expect(audit?.metadata).toMatchObject({ token_number: encounter.token_number });
  });
});
