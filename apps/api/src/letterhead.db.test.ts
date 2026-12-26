import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  asRole,
  attempt,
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
 * T-157, T-175: every owner and doctor edits their own prescription letterhead (style, colors,
 * badge, credentials, contact email, timings, validity, footer, logo) and nobody else's.
 * Reception, nurse, and lab cannot. Clinic A cannot affect Clinic B.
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
    });
    // Nothing of the doctor's: not the style, the credentials or the logo.
    for (const key of ['style', 'header_badge', 'doctor_credentials', 'logo_url']) {
      expect(ownerSave.body.letterhead[key]).toBeUndefined();
    }
    // And the doctor's is as they left it, also after the owner's whole form was saved.
    const wholeForm = await call(ownerA, w.a.clinicId, 'PUT', '/api/settings', {
      letterhead: { mode: 'blank', footer_note: 'Owner footer' },
    });
    expect(wholeForm.body.settings.letterhead).toMatchObject({
      footer_note: 'Owner footer',
      accent_color: 'teal',
    });
    const doctorSees = await call(doctorA, w.a.clinicId, 'GET', '/api/settings');
    expect(doctorSees.body.settings.letterhead).toEqual(doctorSave.body.letterhead);

    // The owner removes a logo they don't have: the doctor's stays.
    expect((await call(ownerA, w.a.clinicId, 'DELETE', '/api/settings/logo')).status).toBe(200);
    const after = await call(doctorA, w.a.clinicId, 'GET', '/api/settings');
    expect(after.body.settings.letterhead.logo_url).toBe(uploadedBody.logo_url);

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

  it('prints each prescription on the letterhead of the doctor who approves it', async () => {
    const { clinicId } = w.a;
    const ownerA = await signIn(w.a.ownerId);
    const doctorA = await signIn(w.a.doctorId);
    await call(doctorA, clinicId, 'PUT', '/api/settings/letterhead', { footer_note: 'Doctor' });
    await call(ownerA, clinicId, 'PUT', '/api/settings/letterhead', { footer_note: 'Owner' });

    const [visit] = await s.patient<{ id: string }[]>`
      INSERT INTO encounters (clinic_id, patient_id, doctor_id, status, token_number)
      VALUES (${clinicId}, ${w.a.patientId}, ${w.a.doctorId}, 'in_consult', 901) RETURNING id`;
    const open = async (cookie: string) =>
      (await call(cookie, clinicId, 'GET', `/api/consult/${visit?.id}`)).body.workspace;

    // A draft: whoever is writing it.
    expect((await open(doctorA)).clinic.letterhead.footer_note).toBe('Doctor');
    expect((await open(ownerA)).clinic.letterhead.footer_note).toBe('Owner');
    expect((await open(doctorA)).prescription.letterhead).toBeNull();

    // Approved by the doctor: theirs, also when the owner opens it, now and in the history.
    await s.patient`
      INSERT INTO prescriptions (clinic_id, encounter_id, version, status, structured_rx,
                                 approved_at, approved_by)
      VALUES (${clinicId}, ${visit?.id ?? ''}, 1, 'approved',
              '{"chief_complaints":[],"diagnosis":[],"medications":[],"investigations":[],"advice":[],"prior_meds_mentioned_not_prescribed":[],"follow_up":null,"audio_quality":null}',
              now(), ${w.a.doctorId})`;
    const seen = await open(ownerA);
    expect(seen.prescription.letterhead.footer_note).toBe('Doctor');
    expect(seen.history[0].letterhead.footer_note).toBe('Doctor');
    expect(seen.clinic.letterhead.footer_note).toBe('Owner');
  });

  it('starts a new doctor from the look of an owner who worked alone, then parts ways', async () => {
    const { clinicId, ownerId, doctorId } = w.b;
    const ownerB = await signIn(ownerId);
    const setDoctor = async (active: boolean) => {
      await s.control`
        UPDATE clinic_memberships SET active = ${active}
         WHERE clinic_id = ${clinicId} AND user_id = ${doctorId}`;
      await refreshMirror(s, clinicId, w.b.target);
    };
    await setDoctor(false);
    await call(ownerB, clinicId, 'PUT', '/api/settings/letterhead', {
      style: 'hospital',
      doctor_credentials: 'Owner only',
    });
    await setDoctor(true);
    const doctorB = await signIn(doctorId);
    const read = async () =>
      (await call(doctorB, clinicId, 'GET', '/api/settings')).body.settings.letterhead;
    expect((await read()).style).toBe('hospital');
    expect((await read()).doctor_credentials).toBeUndefined();

    await call(ownerB, clinicId, 'PUT', '/api/settings/letterhead', { style: 'minimal' });
    expect((await read()).style).toBe('hospital');
  });

  it('the database refuses a letterhead written for somebody else, or by reception', async () => {
    const write = (userId: string, forId: string) =>
      asRole(s.patientApp, { userId, clinicId: w.a.clinicId }, (q) =>
        attempt(
          q,
          `INSERT INTO doctor_letterheads (clinic_id, user_id, letterhead)
          VALUES ('${w.a.clinicId}', '${forId}', '{}')
          ON CONFLICT (clinic_id, user_id) DO UPDATE SET letterhead = '{}'`,
        ),
      );
    for (const [writer, target] of [
      [w.a.doctorId, w.a.ownerId],
      [w.a.ownerId, w.a.doctorId],
      [receptionistAId, receptionistAId],
    ] as const) {
      expect((await write(writer, target)).ok).toBe(false);
    }
  });

  it('gives the shared letterhead, at the upgrade, to everyone who had ever saved it', async () => {
    const file = readFileSync(
      new URL(
        '../../../packages/db/migrations/patient/0037_doctor_letterheads.sql',
        import.meta.url,
      ),
      'utf8',
    );
    const backfill = /INSERT INTO doctor_letterheads[\s\S]*?ON true;/i.exec(file)?.[0] ?? '';
    expect(backfill).not.toBe('');
    const { clinicId, ownerId, doctorId } = w.b;
    await s.patient`DELETE FROM doctor_letterheads WHERE clinic_id = ${clinicId}`;
    await s.patient`UPDATE clinic_settings SET letterhead = '{"style":"hospital"}'
                     WHERE clinic_id = ${clinicId}`;
    await s.patient`
      INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
      VALUES (${clinicId}, ${doctorId}, 'clinic.letterhead_updated', 'clinic', ${clinicId}, '{}')`;
    const rows = await s.patient.begin(async (q) => {
      await q`DELETE FROM doctor_letterheads`;
      await q.unsafe(backfill);
      const got = await q<{ user_id: string; letterhead: unknown }[]>`
        SELECT user_id, letterhead FROM doctor_letterheads WHERE clinic_id = ${clinicId}`;
      return [...got];
    });
    expect(rows.map((r) => r.user_id).sort()).toEqual([ownerId, doctorId].sort());
    expect(rows[0]?.letterhead).toEqual({ style: 'hospital' });
  });
});
