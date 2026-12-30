import { randomUUID } from 'node:crypto';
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
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from './index';

/*
 * T-181: a patient chooses the clinic on the booking page. Clinic B has its own patient database.
 * What must never happen: a clinic of someone else on this clinic's page.
 */

const PROFILE = {
  registration_number: 'TEST-181',
  council: 'Test Medical Council',
  qualifications: ['MBBS'],
  specialty: null,
  signature_url: null,
};
const s = openStack();
const app = createApp({
  databases: {
    controlUrl: CONTROL_APP_URL,
    defaultPatientUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    authUrl: CONTROL_AUTH_URL,
  },
  authEnv: {
    BETTER_AUTH_SECRET: 'test-only-secret-not-used-anywhere-else-0123456789',
    BETTER_AUTH_URL: 'http://localhost:8787',
    WEB_ORIGIN: 'http://localhost:5173',
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
  },
  storage: createMemoryStorage(),
  realtime: createMemoryRealtime(),
  rateLimit: { enabled: false },
});

let w: World;
let ownerOfBoth: string;
const slugs = { a: '', b: '' };

const join = (clinicId: string, userId: string, role: 'owner' | 'doctor') => s.control`
  INSERT INTO clinic_memberships (clinic_id, user_id, role, active, doctor_profile)
  VALUES (${clinicId}, ${userId}, ${role}, true, ${role === 'doctor' ? s.control.json(PROFILE) : null})`;
const setActive = (clinicId: string, userId: string, active: boolean) => s.control`
  UPDATE clinic_memberships SET active = ${active}
   WHERE clinic_id = ${clinicId} AND user_id = ${userId}`;
const setAppointments = async (clinicId: string, on: boolean) => {
  await s.control`
    INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
    VALUES (${clinicId}, 'appointments', ${on}, 'override')
    ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = ${on}`;
};
const mirrorBoth = async () => {
  await refreshMirror(s, w.a.clinicId, w.a.target);
  await refreshMirror(s, w.b.clinicId, w.b.target);
};

interface Info {
  clinic: { slug: string };
  clinics: { slug: string; address: string | null; doctorIds: string[] }[];
  slots: { doctorId: string; slotDate: string; slotTime: string }[];
}
const info = async (slug: string) => {
  const res = await app.request(`/api/public/book/${slug}/info`);
  expect(res.status).toBe(200);
  return (await res.json()) as Info;
};
const offered = async (slug: string) => (await info(slug)).clinics.map((c) => c.slug).sort();

beforeAll(async () => {
  w = await buildWorld(s);
  const rows = await s.control<{ id: string; slug: string }[]>`
    SELECT id, slug FROM clinics WHERE id IN (${w.a.clinicId}, ${w.b.clinicId})`;
  slugs.a = rows.find((r) => r.id === w.a.clinicId)?.slug ?? '';
  slugs.b = rows.find((r) => r.id === w.b.clinicId)?.slug ?? '';
  await s.control`UPDATE clinics SET address = '4 Test Road' WHERE id = ${w.b.clinicId}`;
  await setAppointments(w.a.clinicId, true);
  await setAppointments(w.b.clinicId, true);
  ownerOfBoth = randomUUID();
  await s.control`
    INSERT INTO users (id, email, full_name, email_verified)
    VALUES (${ownerOfBoth}, ${`t181-${ownerOfBoth}@example.test`}, 'Test Owner', true)`;
  const hours = [
    { db: s.patient, clinicId: w.a.clinicId, start: '10:00', end: '11:00' },
    {
      db: w.b.target === 'byo' ? s.byo : s.patient,
      clinicId: w.b.clinicId,
      start: '17:00',
      end: '18:00',
    },
  ];
  for (const { db, clinicId, start, end } of hours) {
    for (let day = 0; day <= 6; day += 1) {
      await db`
        INSERT INTO dk_appointments_slots
          (clinic_id, doctor_id, doctor_name, day_of_week, start_time, end_time, slot_duration_mins)
        VALUES (${clinicId}, ${w.a.doctorId}, 'Test Doctor', ${day}, ${start}, ${end}, 30)`;
    }
  }
  await mirrorBoth();
});
afterAll(async () => {
  await s.end();
});

it('never offers another owner’s clinic, also when one doctor works in both', async () => {
  expect(await offered(slugs.a)).toEqual([]);
  await join(w.b.clinicId, w.a.doctorId, 'doctor');
  await mirrorBoth();
  expect(await offered(slugs.a)).toEqual([]);
  // Owner of one and only a doctor in the other: still two owners.
  await join(w.a.clinicId, ownerOfBoth, 'owner');
  await mirrorBoth();
  expect(await offered(slugs.a)).toEqual([]);
});

it('offers both clinics of one owner, each with its own times, and books in the chosen one', async () => {
  await join(w.b.clinicId, ownerOfBoth, 'owner');
  await mirrorBoth();
  const a = await info(slugs.a);
  expect(a.clinics.map((c) => c.slug).sort()).toEqual([slugs.a, slugs.b].sort());
  expect(a.clinics.map((c) => c.doctorIds)).toEqual([[w.a.doctorId], [w.a.doctorId]]);
  expect(a.clinics.find((c) => c.slug === slugs.b)?.address).toBe('4 Test Road');
  expect(await offered(slugs.b)).toEqual([slugs.a, slugs.b].sort());

  const times = (i: Info) => [
    ...new Set(i.slots.filter((x) => x.doctorId === w.a.doctorId).map((x) => x.slotTime)),
  ];
  const b = await info(slugs.b);
  expect(times(a).sort()).toEqual(['10:00', '10:30']);
  expect(times(b).sort()).toEqual(['17:00', '17:30']);

  const slot = b.slots.filter((x) => x.doctorId === w.a.doctorId).at(-1);
  const book = (slug: string) =>
    app.request(`/api/public/book/${slug}/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        doctorId: slot?.doctorId,
        slotDate: slot?.slotDate,
        slotTime: slot?.slotTime,
        patientPhone: '9000000181',
        patientName: 'Test Patient',
      }),
    });
  // A time of clinic B can't be booked in clinic A.
  expect((await book(slugs.a)).status).toBe(400);
  expect((await book(slugs.b)).status).toBe(201);
});

it('leaves a clinic out once nobody shared can be booked there', async () => {
  // Appointments switched off there; this clinic's own page keeps working.
  await setAppointments(w.b.clinicId, false);
  await mirrorBoth();
  expect(await offered(slugs.a)).toEqual([]);
  await setAppointments(w.b.clinicId, true);
  await mirrorBoth();
  expect(await offered(slugs.a)).toHaveLength(2);

  // The doctor left that clinic. The owner is in both, but takes no appointments.
  await setActive(w.b.clinicId, w.a.doctorId, false);
  await mirrorBoth();
  expect(await offered(slugs.a)).toEqual([]);
  await setActive(w.b.clinicId, w.a.doctorId, true);
  await setActive(w.b.clinicId, ownerOfBoth, false);
  await mirrorBoth();
  expect(await offered(slugs.a)).toEqual([]);
});
