import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  refreshMirror,
  type World,
} from '@clinic-os/db/testing';
import { createMemoryRealtime } from '@clinic-os/station/realtime';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './index';

/*
 * T-175: a clinic with several doctors. An owner who sees patients is offered only their own, each
 * doctor has a fee, and each has their own appointment hours. Letterheads: letterhead.db.test.ts.
 */

const PROFILE = {
  registration_number: 'TEST-175',
  council: 'Test Medical Council',
  qualifications: ['MBBS'],
  specialty: null,
  signature_url: null,
};
const SECRET = 'test-only-secret-not-used-anywhere-else-0123456789';
const ORIGIN = 'http://localhost:5173';
const s = openStack();
const app = createApp({
  databases: {
    controlUrl: CONTROL_APP_URL,
    defaultPatientUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    authUrl: CONTROL_AUTH_URL,
  },
  authEnv: {
    BETTER_AUTH_SECRET: SECRET,
    BETTER_AUTH_URL: 'http://localhost:8787',
    WEB_ORIGIN: ORIGIN,
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
  },
  storage: createMemoryStorage(),
  realtime: createMemoryRealtime(),
  rateLimit: { enabled: false },
});

let w: World;

async function addStaff(clinicId: string, role: 'receptionist' | 'doctor'): Promise<string> {
  const id = randomUUID();
  await s.control`
    INSERT INTO users (id, email, full_name, email_verified)
    VALUES (${id}, ${`t175-${role}-${id.slice(0, 8)}@example.test`}, ${`Test ${role}`}, true)`;
  await s.control`
    INSERT INTO clinic_memberships (clinic_id, user_id, role, active, doctor_profile)
    VALUES (${clinicId}, ${id}, ${role}, true, ${role === 'doctor' ? s.control.json(PROFILE) : null})`;
  return id;
}

async function signIn(userId: string): Promise<string> {
  const token = randomBytes(24).toString('hex');
  await s.control`
    INSERT INTO sessions (user_id, token, expires_at)
    VALUES (${userId}, ${token}, now() + interval '1 day')`;
  const signature = createHmac('sha256', SECRET).update(token).digest('base64');
  return `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
}

async function call(
  cookie: string,
  clinicId: string,
  method: string,
  path: string,
  body?: unknown,
) {
  const res = await app.request(path, {
    method,
    headers: {
      cookie,
      origin: ORIGIN,
      'x-clinic-id': clinicId,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return {
    status: res.status,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test body
    body: (text ? JSON.parse(text) : {}) as Record<string, any>,
  };
}

let owner: string;
let doctor: string;
let reception: string;
let secondId: string;
const clinic = () => w.a.clinicId;

const visitFor = async (doctorId: string | null) => {
  const added = await call(reception, clinic(), 'POST', `/api/patients/${w.a.patientId}/queue`, {
    doctor_id: doctorId,
  });
  return added.body.encounter.id as string;
};

beforeAll(async () => {
  w = await buildWorld(s);
  const receptionId = await addStaff(clinic(), 'receptionist');
  secondId = await addStaff(clinic(), 'doctor');
  for (const dock of ['reception-queue', 'fee-tally', 'appointments']) {
    for (const c of [w.a, w.b]) {
      await s.control`
        INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
        VALUES (${c.clinicId}, ${dock}, true, 'override')
        ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
    }
  }
  await refreshMirror(s, w.a.clinicId, w.a.target);
  await refreshMirror(s, w.b.clinicId, w.b.target);
  owner = await signIn(w.a.ownerId);
  doctor = await signIn(w.a.doctorId);
  reception = await signIn(receptionId);
  await s.patient`UPDATE encounters SET status = 'cancelled' WHERE clinic_id = ${clinic()}`;
});
afterAll(async () => {
  await s.end();
});

describe('an owner who also sees patients', () => {
  it('is offered only their own patients, once they have saved their registration', async () => {
    const theirs = await visitFor(w.a.doctorId);
    await s.patient`UPDATE encounters SET status = 'in_consult', queue_position = NULL WHERE id = ${theirs}`;
    const active = async () =>
      (await call(owner, clinic(), 'GET', '/api/consult/active')).body.workspace?.encounter.id ??
      null;
    const marked = async (id: string) =>
      (await call(owner, clinic(), 'GET', '/api/consult/queue')).body.items.find(
        (i: { encounter_id: string }) => i.encounter_id === id,
      ).with_another_doctor;

    // An owner who only runs the clinic still sees whoever is with the doctor.
    expect([await active(), await marked(theirs)]).toEqual([theirs, false]);

    const saved = await call(owner, clinic(), 'PUT', '/api/settings', {
      owner_doctor_profile: PROFILE,
    });
    expect(saved.status).toBe(200);
    expect([await active(), await marked(theirs)]).toEqual([null, true]);

    // Their own patient opens, and another doctor's still does when they choose it themselves.
    const own = await visitFor(w.a.ownerId);
    await s.patient`UPDATE encounters SET status = 'in_consult', queue_position = NULL WHERE id = ${own}`;
    expect([await active(), await marked(own)]).toEqual([own, false]);
    expect((await call(owner, clinic(), 'GET', `/api/consult/${theirs}`)).status).toBe(200);
  });
});

describe('a fee for each doctor', () => {
  it('is set by the owner, filled in for reception and used for a visit without a payment', async () => {
    const put = (cookie: string, fees: unknown) =>
      call(cookie, clinic(), 'PUT', '/api/settings/doctor-fees', { fees });
    expect((await put(reception, {})).status).toBe(403);
    expect((await put(doctor, {})).status).toBe(403);
    expect((await put(owner, { [w.b.doctorId]: 100 })).body.code).toBe('UNKNOWN_DOCTOR');
    expect((await put(owner, { [secondId]: -1 })).status).toBe(400);
    expect((await put(owner, { [secondId]: 850, [w.a.ownerId]: 0 })).status).toBe(200);

    const settings = (await call(owner, clinic(), 'GET', '/api/settings')).body;
    expect(settings.doctor_fees).toEqual({ [secondId]: 850, [w.a.ownerId]: 0 });
    expect(settings.doctor_ids.sort()).toEqual([w.a.ownerId, w.a.doctorId, secondId].sort());
    expect((await call(reception, clinic(), 'GET', '/api/settings')).body.doctor_fees).toBe(
      undefined,
    );

    const state = (await call(reception, clinic(), 'GET', '/api/d/reception-queue/state')).body;
    const fee = (id: string) =>
      state.doctors.find((d: { id: string }) => d.id === id)?.fee_inr as number | null;
    expect([fee(secondId), fee(w.a.ownerId), fee(w.a.doctorId)]).toEqual([850, 0, null]);

    const visits = {
      second: await visitFor(secondId),
      owner: await visitFor(w.a.ownerId),
      first: await visitFor(w.a.doctorId),
      any: await visitFor(null),
    };
    const summary = (await call(reception, clinic(), 'GET', '/api/d/fee-tally/summary')).body;
    const expected = (id: string) =>
      summary.unpaid.find((u: { encounter_id: string }) => u.encounter_id === id)
        ?.expected_amount_paise;
    expect(Object.values(visits).map(expected)).toEqual([85_000, 0, 50_000, 50_000]);

    // Paid without a fee in the request: the doctor's own fee is what is taken.
    const paid = await call(
      reception,
      clinic(),
      'PATCH',
      `/api/d/reception-queue/queue/${visits.second}/fee`,
      { fee_status: 'cash' },
    );
    expect(paid.status).toBe(200);
    const [row] = await s.patient<{ amount_paise: number }[]>`
      SELECT amount_paise FROM dk_fee_tally_entries WHERE encounter_id = ${visits.second}`;
    expect(row?.amount_paise).toBe(85_000);
  });
});

describe('appointment hours for each doctor', () => {
  const HOURS = '/api/d/appointments/hours';
  const everyDay = (start: string, end: string) =>
    [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start, end }));
  const online = async () => [
    ...(await s.patientApp.begin(
      (q) => q<{ doctor_id: string; slot_time: string }[]>`
        SELECT DISTINCT doctor_id, slot_time::text AS slot_time
          FROM app.public_appointments_list_slots(
            ${clinic()}::uuid, 7)`,
    )),
  ];

  it('are set by the owner only, one doctor at a time, and never overlap', async () => {
    const put = (cookie: string, id: string, body: unknown) =>
      call(cookie, clinic(), 'PUT', `${HOURS}/${id}`, body);
    const good = { slotMins: 30, windows: everyDay('10:00', '11:00') };
    expect((await put(reception, secondId, good)).status).toBe(403);
    expect((await put(owner, w.b.doctorId, good)).body.error).toBe('unknown_doctor');
    for (const windows of [
      [{ day: 1, start: '11:00', end: '10:00' }],
      [{ day: 1, start: '10:00', end: '10:20' }],
      [
        { day: 1, start: '10:00', end: '12:00' },
        { day: 1, start: '11:30', end: '13:00' },
      ],
    ]) {
      expect((await put(owner, secondId, { slotMins: 30, windows })).status).toBe(400);
    }
    expect((await put(owner, secondId, good)).status).toBe(200);
    expect(
      (await put(owner, w.a.doctorId, { slotMins: 15, windows: everyDay('10:00', '10:30') }))
        .status,
    ).toBe(200);

    const { doctors } = (await call(owner, clinic(), 'GET', HOURS)).body;
    const second = doctors.find((d: { id: string }) => d.id === secondId);
    expect(second.slotMins).toBe(30);
    expect(second.windows).toHaveLength(7);

    // Both doctors can be booked at 10:00, and only once each.
    const schedule = async () =>
      (await call(reception, clinic(), 'GET', '/api/d/appointments/schedule?date=2027-01-04')).body;
    const at10 = (await schedule()).days[0].slots.filter(
      (x: { slotTime: string }) => x.slotTime === '10:00',
    );
    expect(at10.map((x: { doctorId: string }) => x.doctorId).sort()).toEqual(
      [secondId, w.a.doctorId].sort(),
    );
    const book = (doctorId: string) =>
      call(reception, clinic(), 'POST', '/api/d/appointments/bookings', {
        patientName: 'Test Patient',
        patientPhone: '9000000175',
        doctorId,
        slotDate: '2027-01-04',
        slotTime: '10:00',
      });
    expect((await book(secondId)).status).toBe(201);
    expect((await book(w.a.doctorId)).status).toBe(201);
    expect((await book(secondId)).status).toBe(409);
    expect((await book(w.b.doctorId)).body.error).toBe('unknown_doctor');

    // Changing the hours keeps what is booked.
    expect((await put(owner, secondId, { slotMins: 30, windows: [] })).status).toBe(200);
    const booked = (await schedule()).bookings.map((b: { doctorId: string }) => b.doctorId);
    expect(booked).toContain(secondId);
    expect((await put(owner, secondId, good)).status).toBe(200);
  });

  it('are also set by a doctor, but only their own (T-181)', async () => {
    const body = { slotMins: 15, windows: everyDay('10:00', '10:30') };
    const list = (await call(doctor, clinic(), 'GET', HOURS)).body.doctors;
    expect(list.map((d: { id: string }) => d.id)).toEqual([w.a.doctorId]);
    expect((await call(doctor, clinic(), 'PUT', `${HOURS}/${w.a.doctorId}`, body)).status).toBe(
      200,
    );
    for (const other of [secondId, w.a.ownerId]) {
      const res = await call(doctor, clinic(), 'PUT', `${HOURS}/${other}`, body);
      expect([res.status, res.body.error]).toEqual([403, 'not_own_hours']);
    }
    expect((await call(reception, clinic(), 'GET', HOURS)).status).toBe(403);
    // Not a member of clinic B, so its hours stay closed whatever clinic the request names.
    expect((await call(doctor, w.b.clinicId, 'GET', HOURS)).status).toBeGreaterThanOrEqual(400);
  });

  it('stop being offered, here and online, when the doctor leaves', async () => {
    const ids = async () => new Set((await online()).map((r) => r.doctor_id));
    expect((await ids()).has(secondId)).toBe(true);
    await s.control`
      UPDATE clinic_memberships SET active = false
       WHERE clinic_id = ${clinic()} AND user_id = ${secondId}`;
    await refreshMirror(s, clinic(), w.a.target);
    expect((await ids()).has(secondId)).toBe(false);
    expect((await ids()).has(w.a.doctorId)).toBe(true);
    const body = (
      await call(reception, clinic(), 'GET', '/api/d/appointments/schedule?date=2027-01-05')
    ).body;
    expect(body.doctors.map((d: { id: string }) => d.id)).not.toContain(secondId);
    expect(body.days[0].slots.map((x: { doctorId: string }) => x.doctorId)).not.toContain(secondId);

    const [slot] = await online();
    const crafted = s.patientApp`
      SELECT * FROM app.public_appointments_create_booking(
        ${clinic()}::uuid, ${secondId}::uuid,
        (now() AT TIME ZONE 'Asia/Kolkata')::date + 1, ${slot?.slot_time ?? '10:00'}::time,
        'Test Patient', '+919000000176', NULL)`;
    await expect(crafted).rejects.toThrow();
  });
});
