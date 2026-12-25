import { createDb } from '@clinic-os/db/client';
import {
  asRole,
  buildWorld,
  openStack,
  PATIENT_APP_URL,
  refreshMirror,
  type World,
} from '@clinic-os/db/testing';
import {
  createDockRouter,
  createStaticEntitlements,
  type DockVariables,
} from '@clinic-os/dock-sdk/server';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api as appointments } from '../../../docks/appointments/api';
import { api as qrCheckin } from '../../../docks/qr-checkin/api';
import { api as reception } from '../../../docks/reception-queue/api';

/*
 * T-110: one rule for queue tokens (patient migration 0019) and live QR arrivals, on a real
 * Postgres with RLS. It lives in the station because it runs three docks side by side, and a dock
 * may not import another dock.
 */

type TestClinic = World['a'];
const DOCKS = ['reception-queue', 'appointments', 'qr-checkin'];
const s = openStack();
// Its own pool: openStack().orm() has one connection, which would run the requests one by one.
const pool = createDb(PATIENT_APP_URL, { max: 12 });
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
  for (const c of [w.a, w.b]) {
    for (const dock of DOCKS) {
      await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                      VALUES (${c.clinicId}, ${dock}, true, 'override')`;
    }
    await refreshMirror(s, c.clinicId);
  }
});
afterAll(async () => {
  await pool.sql.end();
  await s.end();
});

/** All three docks, signed in as a clinic's receptionist. */
function as(c: TestClinic) {
  const app = new Hono<{ Variables: DockVariables }>();
  app.use('*', async (ctx, next) => {
    ctx.set('clinic', { clinicId: c.clinicId, userId: c.ownerId });
    ctx.set('role', 'receptionist');
    ctx.set('db', pool.db);
    await next();
  });
  const entitlements = createStaticEntitlements({ enabled: DOCKS });
  for (const api of [reception, appointments, qrCheckin]) {
    app.route(`/${api.manifest.id}`, createDockRouter(api, entitlements));
  }
  return app;
}

const post = (c: TestClinic, path: string, body: unknown = {}) =>
  as(c).request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

let n = 0;
const nextPhone = () => `+9198111${String((n += 1)).padStart(5, '0')}`;

const NO_CONSENT = {
  ambient_recording: false,
  whatsapp_rx: false,
  language: 'en',
  notice_version: CONSENT_NOTICE_VERSION,
};

function walkIn(c: TestClinic) {
  return post(c, '/reception-queue/check-in', {
    new_patient: { phone: nextPhone(), full_name: 'Test Walk-in', age_years: 40, sex: 'other' },
    fee_status: 'due',
    consent: NO_CONSENT,
  });
}

async function newBooking(c: TestClinic): Promise<string> {
  const minute = String(n % 60).padStart(2, '0');
  const [row] = await s.patient<{ id: string }[]>`
    INSERT INTO dk_appointments_bookings (clinic_id, patient_name, patient_phone, slot_date, slot_time)
    VALUES (${c.clinicId}, 'Test Booking', ${nextPhone()}, '2027-01-04', ${`10:${minute}`})
    RETURNING id`;
  return row?.id ?? '';
}
const checkInBooking = (c: TestClinic, id: string) =>
  post(c, `/appointments/bookings/${id}/check-in`);

async function newQrRequest(c: TestClinic): Promise<string> {
  const phone = nextPhone();
  await s.patientApp`SELECT * FROM app.public_qr_submit_checkin(
    ${c.clinicId}, ${phone}, 'Test QR', 30, NULL, NULL, false, false, 'en')`;
  const [row] = await s.patient<{ id: string }[]>`
    SELECT id FROM dk_qr_checkin_submissions WHERE clinic_id = ${c.clinicId} AND phone = ${phone}`;
  return row?.id ?? '';
}
const confirmQr = (c: TestClinic, id: string) =>
  post(c, `/qr-checkin/submissions/${id}/confirm`, {
    patientId: null,
    consents: { whatsapp_rx: null, ambient_recording: null },
  });

/** What an API path without its own rule does: insert a visit with whatever number it likes. */
const insertAsApi = (c: TestClinic, token: number, createdAt: string | null = null) =>
  asRole(s.patientApp, { userId: c.ownerId, clinicId: c.clinicId }, async (q) => {
    const [row] = await q.unsafe<{ token_number: number; queue_position: number }[]>(
      `INSERT INTO encounters (clinic_id, patient_id, token_number, status, queue_position, created_at)
       VALUES ($1, $2, $3, 'waiting', 0, coalesce($4::timestamptz, now()))
       RETURNING token_number, queue_position`,
      [c.clinicId, c.patientId, token, createdAt],
    );
    return row;
  });

const visitsOf = (c: TestClinic) =>
  s.patient<{ token_number: number; queue_position: number | null }[]>`
    SELECT token_number, queue_position FROM encounters
     WHERE clinic_id = ${c.clinicId} AND status = 'waiting'
     ORDER BY token_number`;

describe('queue tokens', () => {
  // Both clinics start each test with one visit today (token 1, with the doctor) and none waiting.
  beforeEach(async () => {
    for (const c of [w.a, w.b]) {
      await s.patient`UPDATE encounters
                         SET status = 'cancelled', queue_position = NULL,
                             created_at = created_at - interval '3 days'
                       WHERE clinic_id = ${c.clinicId} AND id <> ${c.encounterId}`;
    }
  });

  it('gives different tokens, in queue order, when all three arrive at once', async () => {
    const rounds = 4;
    const jobs: (() => Response | Promise<Response>)[] = [];
    for (let i = 0; i < rounds; i += 1) {
      const booking = await newBooking(w.a);
      const qr = await newQrRequest(w.a);
      jobs.push(
        () => walkIn(w.a),
        () => checkInBooking(w.a, booking),
        () => confirmQr(w.a, qr),
        () => walkIn(w.b),
      );
    }
    const results = await Promise.all(jobs.map((run) => run()));
    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);

    // No gaps, no repeats, and the queue is in token order. Clinic B counts on its own.
    const inOrder = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ token_number: i + 2, queue_position: i }));
    expect([...(await visitsOf(w.a))]).toEqual(inOrder(rounds * 3));
    expect([...(await visitsOf(w.b))]).toEqual(inOrder(rounds));
  });

  it('tells each caller the number that was stored', async () => {
    const walk = (await (await walkIn(w.a)).json()) as Record<string, unknown>;
    expect(walk).toMatchObject({ token_number: 2, queue_position: 0 });
    const booked = await checkInBooking(w.a, await newBooking(w.a));
    expect(await booked.json()).toMatchObject({ tokenNumber: 3, token: 'A-03' });
    const qr = await confirmQr(w.a, await newQrRequest(w.a));
    expect(await qr.json()).toMatchObject({ queueToken: 'A-04' });
  });

  it('starts again each day at midnight in India, whatever number the caller sends', async () => {
    // 23:59 and 00:01 IST on either side of one midnight; both are the same UTC day.
    const late = await insertAsApi(w.a, 900, '2026-01-05T18:29:00Z');
    const later = await insertAsApi(w.a, 900, '2026-01-05T18:29:30Z');
    const early = await insertAsApi(w.a, 900, '2026-01-05T18:31:00Z');
    expect([late?.token_number, later?.token_number, early?.token_number]).toEqual([1, 2, 1]);
    // Yesterday's high numbers don't carry into today.
    expect((await insertAsApi(w.a, 1))?.token_number).toBe(2);
  });
});

describe('QR arrivals at the front desk', () => {
  const waitingAt = async (c: TestClinic) => {
    const res = await as(c).request('/reception-queue/state');
    expect(res.status).toBe(200);
    return ((await res.json()) as { qr_checkins_waiting: number | null }).qr_checkins_waiting;
  };

  it('counts the check-ins waiting and refreshes the open screen on confirm and remove', async () => {
    const before = await waitingAt(w.a);
    const beforeB = await waitingAt(w.b);
    const first = await newQrRequest(w.a);
    const second = await newQrRequest(w.a);
    expect(await waitingAt(w.a)).toBe((before ?? 0) + 2);
    expect(await waitingAt(w.b)).toBe(beforeB);

    const abort = new AbortController();
    const stream = await as(w.a).request('/reception-queue/stream', { signal: abort.signal });
    const reader = stream.body?.getReader();
    const read = async () => new TextDecoder().decode((await reader?.read())?.value);
    expect(await read()).toContain(': connected');

    expect((await confirmQr(w.a, first)).status).toBe(201);
    const event = await read();
    expect(event).toContain('event: queue.updated');
    expect(event).not.toContain('Test QR');
    expect(await waitingAt(w.a)).toBe((before ?? 0) + 1);

    expect((await post(w.a, `/qr-checkin/submissions/${second}/dismiss`)).status).toBe(200);
    expect(await read()).toContain('event: queue.updated');
    expect(await waitingAt(w.a)).toBe(before);
    abort.abort();
  });

  it('gives no count to a clinic without QR check-in, or for another clinic', async () => {
    const [cross] = await asRole(
      s.patientApp,
      { userId: w.a.ownerId, clinicId: w.a.clinicId },
      (q) => q.unsafe(`SELECT app.qr_checkins_waiting($1) AS n`, [w.b.clinicId]),
    );
    expect(cross).toEqual({ n: null });

    await s.control`UPDATE clinic_dock_overrides SET enabled = false
                     WHERE clinic_id = ${w.b.clinicId} AND dock_id = 'qr-checkin'`;
    await refreshMirror(s, w.b.clinicId);
    expect(await waitingAt(w.b)).toBeNull();
  });
});
