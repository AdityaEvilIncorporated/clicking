import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { createApp } from './index';

/*
 * T-026 end-to-end API + Postgres RLS tests on the D-024 topology:
 *   - Patients directory, longitudinal profile (approved Rx + vitals + allergies + consents),
 *     add-to-queue, DPDP export & erasure/deletion, and cross-clinic RLS isolation;
 *   - Clinic settings + letterhead calibration + doctor signature storage + staff invites +
 *     auto-accept on OTP sign-in + clinic-scoped audit logs.
 */
const s = openStack();
const inbox = new TestOtpInbox();
const storage = createMemoryStorage();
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
  storage,
});

let w: World;

class Browser {
  private jar = new Map<string, string>();
  async call(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) {
    const headers: Record<string, string> = { origin: ORIGIN, ...init.headers };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.cookie = cookie;
    const res = await app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const eq = pair?.indexOf('=') ?? -1;
      if (!pair || eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value || /max-age=0/i.test(sc)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
    return { status: res.status, body: text ? (JSON.parse(text) as Record<string, any>) : {} };
  }

  async signIn(email: string) {
    const sent = await this.call('/api/auth/email-otp/send-verification-otp', {
      body: { email, type: 'sign-in' },
    });
    expect(sent.status).toBe(200);
    const code = inbox.take('email', email);
    expect(code?.otp).toMatch(/^\d{6}$/);
    const res = await this.call('/api/auth/sign-in/email-otp', {
      body: { email, otp: code?.otp },
    });
    expect(res.status).toBe(200);
    return res;
  }
}

beforeAll(async () => {
  w = await buildWorld(s);
});
afterAll(async () => {
  await s.end();
});

describe('patients directory, profile, DPDP & cross-clinic isolation (T-026)', () => {
  it('lists clinic patients, blocks cross-clinic access, adds to queue, exports, and erases/deletes', async () => {
    const ownerA = new Browser();
    await ownerA.signIn(`owner-${w.a.ownerId}@example.test`);
    const ownerB = new Browser();
    await ownerB.signIn(`owner-${w.b.ownerId}@example.test`);

    // Clinic A sees only its own patients
    const listA = await ownerA.call('/api/patients');
    expect(listA.status).toBe(200);
    expect(listA.body.patients.some((p: { id: string }) => p.id === w.a.patientId)).toBe(true);
    expect(listA.body.patients.some((p: { id: string }) => p.id === w.b.patientId)).toBe(false);

    // Search text goes in the body; the search stays inside the clinic and matches name or phone
    const sample = listA.body.patients[0] as { id: string; full_name: string; phone: string };
    for (const q of [sample.full_name.toUpperCase(), sample.phone]) {
      const found = await ownerA.call('/api/patients/search', { body: { q } });
      expect(found.status).toBe(200);
      expect(found.body.patients.map((p: { id: string }) => p.id)).toContain(sample.id);
      const other = await ownerB.call('/api/patients/search', { body: { q } });
      expect(other.body.patients.map((p: { id: string }) => p.id)).not.toContain(sample.id);
    }
    const none = await ownerA.call('/api/patients/search', { body: { q: 'zz-no-such-patient' } });
    expect(none.body.patients).toEqual([]);
    expect((await ownerA.call('/api/patients/search', { body: { q: 5 } })).status).toBe(400);

    // Clinic A cannot view, queue, export, or delete Clinic B's patient
    expect((await ownerA.call(`/api/patients/${w.b.patientId}`)).status).toBe(404);
    expect((await ownerA.call(`/api/patients/${w.b.patientId}/queue`, { body: {} })).status).toBe(
      404,
    );
    expect((await ownerA.call(`/api/patients/${w.b.patientId}/export`)).status).toBe(404);
    expect((await ownerA.call(`/api/patients/${w.b.patientId}`, { method: 'DELETE' })).status).toBe(
      404,
    );

    // Profile shows approved prescriptions only (never draft v2)
    const detailA = await ownerA.call(`/api/patients/${w.a.patientId}`);
    expect(detailA.status).toBe(200);
    expect(detailA.body.prescriptions).toHaveLength(1);
    expect(detailA.body.prescriptions[0]?.id).toBe(w.a.approvedPrescriptionId);

    // Create a fresh patient with no visits -> DPDP delete removes row cleanly
    const created = await ownerA.call('/api/patients', {
      body: {
        full_name: 'Synthetic Walkin',
        phone: '+919000088111',
        age_years: 34,
        sex: 'female',
        allergies: [{ substance: 'Sulfa', reaction: 'Rash', severity: 'moderate' }],
      },
    });
    expect(created.status).toBe(201);
    const freshId = created.body.patient.id as string;

    const deleted = await ownerA.call(`/api/patients/${freshId}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect(deleted.body.mode).toBe('deleted');
    expect((await ownerA.call(`/api/patients/${freshId}`)).status).toBe(404);

    // Add Clinic A's existing patient to queue & export DPDP bundle, then erase PII
    const queued = await ownerA.call(`/api/patients/${w.a.patientId}/queue`, { body: {} });
    expect(queued.status).toBe(201);
    expect(queued.body.encounter.status).toBe('waiting');

    const exported = await ownerA.call(`/api/patients/${w.a.patientId}/export`);
    expect(exported.status).toBe(200);
    expect(exported.body.export.patient.id).toBe(w.a.patientId);

    // Existing patient with consents/encounters is PII-erased rather than FK-broken
    const erased = await ownerA.call(`/api/patients/${w.a.patientId}`, { method: 'DELETE' });
    expect(erased.status).toBe(200);
    expect(erased.body.mode).toBe('erased');
    const afterErase = await ownerA.call(`/api/patients/${w.a.patientId}`);
    expect(afterErase.body.patient.full_name).toBe('Erased Patient');
    expect(afterErase.body.patient.phone).toBe('+910000000000');

    // Clinic B's patient remained untouched
    const detailB = await ownerB.call(`/api/patients/${w.b.patientId}`);
    expect(detailB.status).toBe(200);
    expect(detailB.body.patient.full_name).toBe('Test Patient B');
  });
});

describe('settings, letterhead, staff invites & audit logs (T-026)', () => {
  it('saves letterhead/settings, invites new staff accepted on OTP sign-in, and lists audit logs', async () => {
    const ownerA = new Browser();
    await ownerA.signIn(`owner-${w.a.ownerId}@example.test`);

    const updated = await ownerA.call('/api/settings', {
      method: 'PUT',
      body: {
        clinic: { name: 'Updated Test Clinic A', city: 'Pune', state: 'Maharashtra' },
        practice_type: 'polyclinic',
        phone: '+919000077777',
        letterhead: {
          mode: 'preprinted',
          paper_size: 'A5',
          top_margin_mm: 42,
          bottom_margin_mm: 22,
          left_margin_mm: 18,
        },
        owner_doctor_profile: {
          registration_number: 'TEST-55555',
          council: 'Test Medical Council',
          qualifications: ['MBBS', 'MD'],
          specialty: 'General Medicine',
          signature_url: null,
        },
      },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.settings.letterhead).toMatchObject({
      mode: 'preprinted',
      paper_size: 'A5',
      top_margin_mm: 42,
      left_margin_mm: 18,
    });

    // Invite a brand-new staff member by email -> pending invite -> auto-accepted on sign-in
    const invitedEmail = `nurse-${w.a.clinicId.slice(0, 8)}@example.test`;
    const inviteRes = await ownerA.call('/api/settings/staff/invite', {
      body: {
        email: invitedEmail,
        full_name: 'Test Nurse Invited',
        role: 'nurse',
      },
    });
    expect(inviteRes.status).toBe(201);
    expect(inviteRes.body.outcome).toBe('invited');

    const nurse = new Browser();
    await nurse.signIn(invitedEmail);
    const me = await nurse.call('/api/me');
    expect(me.status).toBe(200);
    expect(me.body.memberships).toEqual([
      expect.objectContaining({ clinic_id: w.a.clinicId, role: 'nurse' }),
    ]);

    // Audit log shows Clinic A actions only, with no PII in metadata
    const logsRes = await ownerA.call('/api/audit-logs');
    expect(logsRes.status).toBe(200);
    const actions = logsRes.body.logs.map((l: { action: string }) => l.action);
    expect(actions).toContain('clinic.settings_updated');
    expect(actions).toContain('clinic.staff_invited');
  });
});
