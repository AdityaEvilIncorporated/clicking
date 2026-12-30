import { randomUUID } from 'node:crypto';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './index';

/*
 * T-167: Multi-clinic hub summary (GET /api/workspaces/summary) and doctor credential sync
 * (POST /api/workspaces/sync-doctor-profile) preserving each clinic's own cabin.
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

class Browser {
  private jar = new Map<string, string>();
  constructor(readonly email: string) {}

  async call(method: string, path: string, body?: unknown) {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await app.request(path, {
      method,
      headers: {
        origin: ORIGIN,
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0] ?? '';
      const eq = pair.indexOf('=');
      const [name, value] = [pair.slice(0, eq).trim(), pair.slice(eq + 1).trim()];
      if (!value || /max-age=0/i.test(line)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    const text = await res.text();
    const json = res.headers.get('content-type')?.includes('json') && text;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
    return { status: res.status, body: (json ? JSON.parse(text) : {}) as Record<string, any> };
  }

  async signIn() {
    await this.call('POST', '/api/auth/email-otp/send-verification-otp', {
      email: this.email,
      type: 'sign-in',
    });
    const otp = inbox.take('email', this.email)?.otp;
    const res = await this.call('POST', '/api/auth/sign-in/email-otp', { email: this.email, otp });
    expect(res.status).toBe(200);
  }
}

let w: World;
let multiDoc: Browser;
let multiDocId: string;

beforeAll(async () => {
  w = await buildWorld(s);
  multiDocId = randomUUID();
  const email = `t167-doc-${multiDocId}@example.test`;
  await s.control`INSERT INTO users (id, email, full_name) VALUES (${multiDocId}, ${email}, 'Dr. Multi Test')`;

  // Active doctor membership in Clinic A (source) and Clinic B (target, different cabin).
  const profileA = {
    registration_number: 'MH-NEW-9999',
    council: 'Maharashtra Medical Council',
    qualifications: ['MBBS', 'MD'],
    specialty: 'General Medicine',
    cabin: 'Cabin A1',
    signature_url: 'https://example.test/sig-a.png',
  };
  const profileB = {
    registration_number: 'MH-OLD-1111',
    council: 'Old Council',
    qualifications: ['MBBS'],
    specialty: null,
    cabin: 'Cabin B7',
    signature_url: null,
  };
  await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role, doctor_profile)
    VALUES (${w.a.clinicId}, ${multiDocId}, 'doctor', ${s.control.json(profileA)})`;
  await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role, doctor_profile)
    VALUES (${w.b.clinicId}, ${multiDocId}, 'doctor', ${s.control.json(profileB)})`;

  multiDoc = new Browser(email);
  await multiDoc.signIn();
  await multiDoc.call('POST', '/api/workspaces/select', { clinic_id: w.a.clinicId });
});

afterAll(async () => {
  await s.end();
});

describe('multi-clinic workspaces summary and credential sync', () => {
  it('returns summary counts across clinics with zero PHI and respects active clinic isolation', async () => {
    const res = await multiDoc.call('GET', '/api/workspaces/summary');
    expect(res.status).toBe(200);
    expect(res.body.activeClinicId).toBe(w.a.clinicId);
    expect(res.body.max_owned_clinics).toBe(3);
    expect(res.body.owned_count).toBe(0);
    expect(res.body.clinics).toHaveLength(2);

    const clinicA = res.body.clinics.find(
      (c: { clinic_id: string }) => c.clinic_id === w.a.clinicId,
    );
    const clinicB = res.body.clinics.find(
      (c: { clinic_id: string }) => c.clinic_id === w.b.clinicId,
    );
    expect(clinicA.doctor_profile_summary).toMatchObject({
      registration_number: 'MH-NEW-9999',
      cabin: 'Cabin A1',
      has_signature: true,
    });
    expect(clinicB.doctor_profile_summary).toMatchObject({
      registration_number: 'MH-OLD-1111',
      cabin: 'Cabin B7',
      has_signature: false,
    });
    // Zero PHI: no raw patient names/phones or signature URLs in summary payload.
    expect(JSON.stringify(res.body)).not.toContain('https://example.test/sig-a.png');
    expect(typeof clinicA.waiting_count).toBe('number');
    expect(typeof clinicA.completed_today).toBe('number');
  });

  it('syncs doctor credentials to other active doctor clinics while preserving each clinic cabin', async () => {
    const syncRes = await multiDoc.call('POST', '/api/workspaces/sync-doctor-profile', {
      source_clinic_id: w.a.clinicId,
    });
    expect(syncRes.status).toBe(200);
    expect(syncRes.body.updated_count).toBe(1);

    const [rowB] = await s.control<{ doctor_profile: Record<string, unknown> }[]>`
      SELECT doctor_profile
        FROM clinic_memberships
       WHERE clinic_id = ${w.b.clinicId} AND user_id = ${multiDocId}`;
    expect(rowB?.doctor_profile).toMatchObject({
      registration_number: 'MH-NEW-9999',
      council: 'Maharashtra Medical Council',
      qualifications: ['MBBS', 'MD'],
      specialty: 'General Medicine',
      signature_url: 'https://example.test/sig-a.png',
      cabin: 'Cabin B7',
    });

    // Does not affect another doctor's profile in Clinic B.
    const [otherDocB] = await s.control<{ doctor_profile: Record<string, unknown> }[]>`
      SELECT doctor_profile
        FROM clinic_memberships
       WHERE clinic_id = ${w.b.clinicId} AND user_id = ${w.b.doctorId}`;
    expect(otherDocB?.doctor_profile?.registration_number).not.toBe('MH-NEW-9999');
  });

  it('refuses sync when caller is not a doctor in the source clinic', async () => {
    const owner = new Browser(`owner-${w.a.ownerId}@example.test`);
    await owner.signIn();
    await owner.call('POST', '/api/workspaces/select', { clinic_id: w.a.clinicId });
    const refused = await owner.call('POST', '/api/workspaces/sync-doctor-profile', {
      source_clinic_id: w.a.clinicId,
    });
    expect(refused.status).toBe(403);
  });

  describe('"Multiple clinics" (T-184)', () => {
    const body = (clinic_name: string) => ({ clinic_name });
    const flip = (clinicId: string, enabled: boolean) => s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
      VALUES (${clinicId}, 'multi-location', ${enabled}, 'override')
      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = EXCLUDED.enabled`;

    it('off stops adding clinics only: the ones there stay reachable, and on brings it back', async () => {
      const owner = new Browser(`t184-${randomUUID()}@example.test`);
      await owner.signIn();
      const mayAdd = async () => (await owner.call('GET', '/api/me')).body.mayAddClinic === true;
      // The first clinic never needs the switch; nothing offers to add one to a person without any.
      expect(await mayAdd()).toBe(false);
      const first = await owner.call('POST', '/api/onboarding/complete', body('Test One'));
      // A sign-up is closed too, until its price is set and its owner has agreed (T-185).
      const early = await owner.call('GET', '/api/patients');
      expect([first.body.opens_later, early.status, early.body.clinicAccess.reason]).toEqual([
        true,
        402,
        'price',
      ]);
      await s.control`UPDATE clinics_to_open SET opened_at = now()
        WHERE clinic_id = ${first.body.clinic.id}`;
      const second = await owner.call('POST', '/api/onboarding/complete', body('Test Two'));
      expect(second.body.opens_later).toBe(true);
      expect([first.status, second.status]).toEqual([201, 201]);
      const [one, two] = [first.body.clinic.id as string, second.body.clinic.id as string];

      // The first one stays open. The second is closed, and so are its public pages.
      expect((await owner.call('GET', '/api/me')).body.activeClinicId).toBe(one);
      expect((await owner.call('GET', '/api/patients')).status).toBe(200);
      const closed = (await owner.call('GET', '/api/workspaces/summary')).body.clinics.map(
        (c: { clinic_id: string; opens_after: string | null }) => [c.clinic_id, c.opens_after],
      );
      expect(new Map(closed)).toEqual(
        new Map([
          [one, null],
          [two, 'price'],
        ]),
      );
      await owner.call('POST', '/api/workspaces/select', { clinic_id: two });
      const stopped = await owner.call('GET', '/api/patients');
      expect([stopped.status, stopped.body.clinicAccess.reason]).toEqual([402, 'price']);
      const docksOn = async (id: string) => {
        const [r] = await s.control<{ n: number }[]>`
          SELECT jsonb_array_length(app.mirror_snapshot(${id}) -> 'docks') AS n`;
        return r?.n ?? 0;
      };
      expect(await docksOn(one)).toBeGreaterThan(0);
      expect(await docksOn(two)).toBe(0);
      await s.control`UPDATE clinics_to_open SET opened_at = now() WHERE clinic_id = ${two}`;
      expect(await docksOn(two)).toBeGreaterThan(0);

      // On in one of the two is enough.
      await flip(one, false);
      expect(await mayAdd()).toBe(true);
      await flip(two, false);
      expect(await mayAdd()).toBe(false);
      const refused = await owner.call('POST', '/api/onboarding/complete', body('Test Three'));
      expect(refused).toMatchObject({ status: 409, body: { code: 'ADD_CLINIC_OFF' } });
      expect((await owner.call('GET', '/api/workspaces/summary')).body).toMatchObject({
        owned_count: 2,
        may_add_clinic: false,
      });
      for (const id of [one, two]) {
        expect((await owner.call('POST', '/api/workspaces/select', { clinic_id: id })).status).toBe(
          200,
        );
        expect((await owner.call('GET', '/api/clinic/bootstrap')).body.clinic.id).toBe(id);
      }

      // A clinic that is stopped does not count, even with the switch on.
      await flip(one, true);
      expect(await mayAdd()).toBe(true);
      await s.control`UPDATE clinic_subscriptions SET status = 'paused' WHERE clinic_id = ${one}`;
      expect(await mayAdd()).toBe(false);
      await s.control`UPDATE clinic_subscriptions SET status = 'active' WHERE clinic_id = ${one}`;
      expect(
        (await owner.call('POST', '/api/onboarding/complete', body('Test Three'))).status,
      ).toBe(201);
      // Three is the most.
      expect(await mayAdd()).toBe(false);
    });

    it('is never offered to somebody who only works in a clinic', async () => {
      expect((await multiDoc.call('GET', '/api/me')).body.mayAddClinic).toBeUndefined();
    });
  });
});
