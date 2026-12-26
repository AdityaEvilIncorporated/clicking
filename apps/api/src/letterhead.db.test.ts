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
 * T-157: owners and doctors can edit the clinic prescription letterhead (style, colors, badge,
 * credentials, contact email, timings, validity, footer, logo). Reception, nurse, and lab cannot.
 * Clinic A cannot affect Clinic B.
 */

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
let receptionistAId: string;
let labAId: string;

async function addStaff(clinicId: string, role: 'receptionist' | 'lab'): Promise<string> {
  const id = randomUUID();
  await s.control`
    INSERT INTO users (id, email, full_name, email_verified)
    VALUES (${id}, ${`t157-${role}-${id.slice(0, 8)}@example.test`}, ${`Test ${role}`}, true)`;
  await s.control`
    INSERT INTO clinic_memberships (clinic_id, user_id, role, active)
    VALUES (${clinicId}, ${id}, ${role}, true)`;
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

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

beforeAll(async () => {
  w = await buildWorld(s);
  receptionistAId = await addStaff(w.a.clinicId, 'receptionist');
  labAId = await addStaff(w.a.clinicId, 'lab');
  await refreshMirror(s, w.a.clinicId, w.a.target);
});
afterAll(async () => {
  await s.end();
});

describe('editable letterhead (T-157)', () => {
  it('lets owner and doctor save hospital letterhead and upload logo, refuses other roles, isolates clinics', async () => {
    const ownerA = await signIn(w.a.ownerId);
    const doctorA = await signIn(w.a.doctorId);
    const receptionA = await signIn(receptionistAId);
    const labA = await signIn(labAId);
    const ownerB = await signIn(w.b.ownerId);

    // Doctor uploads logo.
    const upload = await app.request('/api/settings/logo', {
      method: 'POST',
      headers: {
        cookie: doctorA,
        origin: ORIGIN,
        'x-clinic-id': w.a.clinicId,
        'content-type': 'image/png',
      },
      body: PNG,
    });
    expect(upload.status).toBe(201);
    const uploadedBody = (await upload.json()) as { logo_url: string };
    expect(uploadedBody.logo_url).toMatch(/^\/api\/settings\/logo\?key=/);

    // Doctor saves hospital letterhead; logo_url must be preserved even if omitted.
    const doctorSave = await call(doctorA, w.a.clinicId, 'PUT', '/api/settings/letterhead', {
      mode: 'blank',
      paper_size: 'A4',
      top_margin_mm: 24,
      bottom_margin_mm: 20,
      left_margin_mm: 14,
      style: 'hospital',
      accent_color: 'navy',
      show_emblem: true,
      header_badge: 'MAIN BRANCH\nTESTPUR',
      doctor_credentials: 'Senior Consultant, General Medicine',
      email: 'desk@example.test',
      opening_hours: 'Mon–Sat 9am–2pm',
      footer_note: 'Test Market, Testpur',
      show_drug_count: true,
      valid_days: 7,
    });
    expect(doctorSave.status).toBe(200);
    expect(doctorSave.body.letterhead).toMatchObject({
      style: 'hospital',
      accent_color: 'navy',
      header_badge: 'MAIN BRANCH\nTESTPUR',
      doctor_credentials: 'Senior Consultant, General Medicine',
      valid_days: 7,
      logo_url: uploadedBody.logo_url,
    });

    // Owner updates accent_color with a partial payload; omitted mode/paper_size/margins stay intact.
    const preprintedSave = await call(ownerA, w.a.clinicId, 'PUT', '/api/settings/letterhead', {
      mode: 'preprinted',
      paper_size: 'A5',
      top_margin_mm: 40,
      bottom_margin_mm: 30,
      left_margin_mm: 18,
    });
    expect(preprintedSave.status).toBe(200);

    const ownerSave = await call(ownerA, w.a.clinicId, 'PUT', '/api/settings/letterhead', {
      accent_color: 'teal',
    });
    expect(ownerSave.status).toBe(200);
    expect(ownerSave.body.letterhead).toMatchObject({
      mode: 'preprinted',
      paper_size: 'A5',
      top_margin_mm: 40,
      bottom_margin_mm: 30,
      left_margin_mm: 18,
      accent_color: 'teal',
      style: 'hospital',
      header_badge: 'MAIN BRANCH\nTESTPUR',
      logo_url: uploadedBody.logo_url,
    });

    // Receptionist and lab are forbidden.
    const denied = await call(receptionA, w.a.clinicId, 'PUT', '/api/settings/letterhead', {
      mode: 'blank',
      paper_size: 'A4',
      top_margin_mm: 24,
      bottom_margin_mm: 20,
    });
    expect(denied.status).toBe(403);
    const deniedLab = await call(labA, w.a.clinicId, 'PUT', '/api/settings/letterhead', {
      mode: 'blank',
      paper_size: 'A4',
      top_margin_mm: 24,
      bottom_margin_mm: 20,
    });
    expect(deniedLab.status).toBe(403);

    // Clinic B stays untouched.
    const clinicBSettings = await call(ownerB, w.b.clinicId, 'GET', '/api/settings');
    expect(clinicBSettings.status).toBe(200);
    expect(clinicBSettings.body.settings.letterhead.style).toBeUndefined();
  });
});
