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
import { TestOtpInbox } from '@clinic-os/station/auth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './index';

/*
 * T-163: custom-prefix Patient IDs, patient code search, PATCH demographics, doctor attribution on
 * patient record, encounter doctor reassignment, and per-doctor Owner Overview breakdown.
 */

const s = openStack();
const inbox = new TestOtpInbox();
const ORIGIN = 'http://localhost:5173';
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
    WEB_ORIGIN: ORIGIN,
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
  },
  testInbox: inbox,
});

async function signIn(email: string): Promise<string> {
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  await post('/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' });
  const res = await post('/api/auth/sign-in/email-otp', {
    email,
    otp: inbox.take('email', email)?.otp,
  });
  expect(res.status).toBe(200);
  return res.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
}

async function call(cookie: string, method: string, path: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: {
      origin: ORIGIN,
      cookie,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, any> };
}

let w: World;
let ownerCookie: string;
let doctorCookie: string;
let secondDoctorId: string;

beforeAll(async () => {
  w = await buildWorld(s);
  secondDoctorId = randomUUID();
  const secondEmail = `doc2-${secondDoctorId}@example.test`;
  await s.control`INSERT INTO users (id, email, full_name)
    VALUES (${secondDoctorId}, ${secondEmail}, 'Dr. Second Synthetic')`;
  await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role, doctor_profile)
    VALUES (
      ${w.a.clinicId},
      ${secondDoctorId},
      'doctor',
      ${s.control.json({
        registration_number: 'DOC2-9001',
        council: 'Test Medical Council',
        qualifications: ['MBBS', 'MD'],
        specialty: 'Pediatrics',
        cabin: 'Cabin 2',
        signature_url: null,
      })}
    )`;
  await refreshMirror(s, w.a.clinicId);
  ownerCookie = await signIn(`owner-${w.a.ownerId}@example.test`);
  doctorCookie = await signIn(`doctor-${w.a.doctorId}@example.test`);
});

afterAll(async () => {
  await s.end();
});

describe('T-163: custom-prefix Patient ID, full record, and multi-doctor core', () => {
  it('assigns default P-xxxx IDs, applies custom prefix only to new patients, and searches by ID', async () => {
    const first = await call(ownerCookie, 'POST', '/api/patients', {
      full_name: 'Default Prefix Patient',
      phone: '+919000012301',
    });
    expect(first.status).toBe(201);
    expect(first.body.patient.patient_code).toMatch(/^P-\d{4,}$/);
    const firstCode = String(first.body.patient.patient_code);

    const setPrefix = await call(ownerCookie, 'PUT', '/api/settings', {
      patient_id_prefix: 'shc',
    });
    expect(setPrefix.status).toBe(200);
    expect(setPrefix.body.settings.patient_id_prefix).toBe('SHC');

    const second = await call(ownerCookie, 'POST', '/api/patients', {
      full_name: 'Custom Prefix Patient',
      phone: '+919000012302',
    });
    expect(second.status).toBe(201);
    const secondCode = String(second.body.patient.patient_code);
    const secondNum = Number(second.body.patient.patient_number);
    expect(secondCode).toBe(`SHC-${String(secondNum).padStart(4, '0')}`);

    // Existing patient kept their original ID.
    const firstReload = await call(ownerCookie, 'GET', `/api/patients/${first.body.patient.id}`);
    expect(firstReload.body.patient.patient_code).toBe(firstCode);

    // Search by exact code, compact code without hyphen, prefix, and number.
    for (const q of [
      secondCode,
      secondCode.replace('-', '').toLowerCase(),
      'SHC-',
      String(secondNum),
    ]) {
      const hit = await call(ownerCookie, 'POST', '/api/patients/search', { q });
      expect(hit.status, q).toBe(200);
      expect(
        hit.body.patients.some((p: { id: string }) => p.id === second.body.patient.id),
        `query "${q}" should match ${secondCode}`,
      ).toBe(true);
    }
  });

  it('updates demographics via PATCH /api/patients/:id with non-PII audit and blocks erased records', async () => {
    const created = await call(ownerCookie, 'POST', '/api/patients', {
      full_name: 'Original Name',
      phone: '+919000012303',
      age_years: 30,
    });
    const id = String(created.body.patient.id);

    const updated = await call(ownerCookie, 'PATCH', `/api/patients/${id}`, {
      full_name: 'Updated Name',
      age_years: 31,
      weight_kg: 68.5,
    });
    expect(updated.status).toBe(200);
    expect(updated.body.patient).toMatchObject({
      full_name: 'Updated Name',
      age_years: 31,
      weight_kg: 68.5,
    });

    const [audit] = await s.patient<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit_logs
       WHERE clinic_id = ${w.a.clinicId} AND entity_id = ${id} AND action = 'patient.updated'
       ORDER BY occurred_at DESC LIMIT 1`;
    expect(audit?.metadata).toMatchObject({ fields: 'full_name,age_years,weight_kg' });
    expect(JSON.stringify(audit)).not.toContain('Updated Name');

    // Mark patient erased and confirm PATCH is rejected with 409.
    await s.patient`UPDATE patients SET phone = '+910000000000', full_name = 'Erased Patient' WHERE id = ${id}`;
    const blocked = await call(ownerCookie, 'PATCH', `/api/patients/${id}`, {
      full_name: 'Cannot Restore',
    });
    expect(blocked.status).toBe(409);
  });

  it('attributes doctors on patient record, reassigns active encounters, and reports by_doctor overview', async () => {
    const queued = await call(ownerCookie, 'POST', `/api/patients/${w.a.patientId}/queue`, {
      doctor_id: w.a.doctorId,
    });
    expect(queued.status).toBe(201);
    const encId = String(queued.body.encounter.id);

    // Only doctors a visit can be given to are offered: not an owner who doesn't see patients.
    const open = await call(doctorCookie, 'GET', `/api/consult/${encId}`);
    expect(open.status).toBe(200);
    const offered = open.body.workspace.doctors.map((d: { id: string }) => d.id);
    expect(offered).toEqual(expect.arrayContaining([w.a.doctorId, secondDoctorId]));
    expect(offered).not.toContain(w.a.ownerId);

    // Reassign to second doctor with cabin.
    await s.patient`UPDATE encounters SET status = 'in_consult', queue_position = NULL,
             doctor_id = ${w.a.doctorId}
       WHERE id = ${encId}`;
    const reassigned = await call(doctorCookie, 'PATCH', `/api/consult/${encId}/doctor`, {
      doctor_id: secondDoctorId,
    });
    expect(reassigned.status).toBe(200);
    expect(reassigned.body).toMatchObject({
      ok: true,
      doctor_id: secondDoctorId,
      doctor_name: 'Dr. Second Synthetic',
      doctor_cabin: 'Cabin 2',
    });

    // The patient waits for the new doctor, who may have someone in the cabin: a visit left in
    // consultation would be closed unseen when that doctor calls the next patient.
    const [moved] = await s.patient<{ status: string }[]>`
      SELECT status FROM encounters WHERE id = ${encId}`;
    expect(moved?.status).toBe('waiting');

    // Foreign doctor is rejected.
    const badDoc = await call(doctorCookie, 'PATCH', `/api/consult/${encId}/doctor`, {
      doctor_id: w.b.doctorId,
    });
    expect(badDoc.status).toBe(400);

    // Patient detail returns doctor_name and doctor_cabin on encounters.
    const detail = await call(ownerCookie, 'GET', `/api/patients/${w.a.patientId}`);
    expect(detail.status).toBe(200);
    const enc = detail.body.encounters.find((e: { id: string }) => e.id === encId);
    expect(enc).toMatchObject({
      doctor_id: secondDoctorId,
      doctor_name: 'Dr. Second Synthetic',
      doctor_cabin: 'Cabin 2',
    });

    // Owner overview includes by_doctor breakdown.
    const overview = await call(ownerCookie, 'GET', '/api/owner/overview');
    expect(overview.status).toBe(200);
    const doc2Row = overview.body.by_doctor.find(
      (d: { doctor_id: string }) => d.doctor_id === secondDoctorId,
    );
    expect(doc2Row).toMatchObject({
      doctor_name: 'Dr. Second Synthetic',
      specialty: 'Pediatrics',
      cabin: 'Cabin 2',
    });
    expect(doc2Row.patients_seen).toBeGreaterThanOrEqual(1);
  });
});
