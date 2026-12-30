import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import {
  asRole,
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type ClinicWorld,
  type World,
} from '@clinic-os/db/testing';
import { createApp } from './index';

/*
 * T-082 through the real API, sessions and both databases: remove a member, change a role,
 * cancel an invitation. Clinic B keeps its patients in its own (BYO) database.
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
  storage: createMemoryStorage(),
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

const signedIn = async (email: string) => {
  const browser = new Browser();
  await browser.signIn(email);
  return browser;
};
const inClinic = (clinicId: string) => ({ headers: { 'x-clinic-id': clinicId } });

async function memberId(clinicId: string, userId: string): Promise<string> {
  const [m] = await s.control<{ id: string }[]>`
    SELECT id FROM clinic_memberships WHERE clinic_id = ${clinicId} AND user_id = ${userId}`;
  if (!m) throw new Error('no membership');
  return m.id;
}

/** What the user can read in a clinic's patient DB, straight through RLS. */
const visiblePatients = (c: ClinicWorld, userId: string) =>
  asRole(
    s.app(c.target),
    { userId, clinicId: c.clinicId },
    (q) => q`SELECT id FROM patients WHERE clinic_id = ${c.clinicId}`,
  );

const mirrorRole = async (c: ClinicWorld, userId: string) =>
  (
    await s.owner(c.target)<{ role: string }[]>`
      SELECT role FROM clinic_members_cache
       WHERE clinic_id = ${c.clinicId} AND user_id = ${userId}`
  )[0]?.role;

const auditRows = (c: ClinicWorld, action: string) =>
  s.owner(c.target)`
    SELECT actor_user_id, entity_type, entity_id, metadata FROM audit_logs
     WHERE clinic_id = ${c.clinicId} AND action = ${action}`;

beforeAll(async () => {
  await buildWorld(s);
});
beforeEach(async () => {
  w = await buildWorld(s, { b: 'byo' });
});
afterAll(async () => {
  await s.end();
});

describe('remove a staff member', () => {
  for (const key of ['a', 'b'] as const) {
    it(`refuses their next request in both databases (${key === 'a' ? 'shared' : 'own'} patient DB)`, async () => {
      const c = w[key];
      const owner = await signedIn(`owner-${c.ownerId}@example.test`);
      const doctor = await signedIn(`doctor-${c.doctorId}@example.test`);
      expect((await doctor.call('/api/patients')).status).toBe(200);
      expect(await visiblePatients(c, c.doctorId)).toHaveLength(1);

      const path = `/api/settings/staff/members/${await memberId(c.clinicId, c.doctorId)}`;
      const removed = await owner.call(path, { method: 'DELETE' });
      expect(removed.status).toBe(200);

      expect((await doctor.call('/api/patients')).status).toBe(401);
      expect((await doctor.call('/api/settings')).status).toBe(401);
      // The mirror was refreshed by the removal itself, before anyone else's request.
      expect(await mirrorRole(c, c.doctorId)).toBeUndefined();
      expect(await visiblePatients(c, c.doctorId)).toHaveLength(0);

      // Signing in again gives an account with no clinic.
      const again = await signedIn(`doctor-${c.doctorId}@example.test`);
      expect((await again.call('/api/patients', inClinic(c.clinicId))).status).toBe(403);

      expect(await auditRows(c, 'clinic.staff_removed')).toEqual([
        {
          actor_user_id: c.ownerId,
          entity_type: 'membership',
          entity_id: c.doctorId,
          metadata: { role: 'doctor' },
        },
      ]);
      expect((await owner.call(path, { method: 'DELETE' })).status).toBe(404);
      expect(await auditRows(c, 'clinic.staff_removed')).toHaveLength(1);
    });
  }

  it('someone who works at two clinics stays signed in and keeps the other one', async () => {
    await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role)
                    VALUES (${w.b.clinicId}, ${w.a.doctorId}, 'receptionist')`;
    const owner = await signedIn(`owner-${w.a.ownerId}@example.test`);
    const doctor = await signedIn(`doctor-${w.a.doctorId}@example.test`);
    const at = async (c: ClinicWorld) =>
      (await doctor.call('/api/patients', inClinic(c.clinicId))).status;
    expect([await at(w.a), await at(w.b)]).toEqual([200, 200]);

    const id = await memberId(w.a.clinicId, w.a.doctorId);
    expect(
      (await owner.call(`/api/settings/staff/members/${id}`, { method: 'DELETE' })).status,
    ).toBe(200);
    expect([await at(w.a), await at(w.b)]).toEqual([403, 200]);
  });
});

describe('change a role', () => {
  it('applies at once, updates the mirror and records role codes only', async () => {
    const owner = await signedIn(`owner-${w.a.ownerId}@example.test`);
    const doctor = await signedIn(`doctor-${w.a.doctorId}@example.test`);
    const path = `/api/settings/staff/members/${await memberId(w.a.clinicId, w.a.doctorId)}`;
    const toNurse = { method: 'PATCH', body: { role: 'nurse' } };
    expect((await owner.call(path, toNurse)).status).toBe(200);
    expect(await mirrorRole(w.a, w.a.doctorId)).toBe('nurse');
    expect((await doctor.call('/api/settings')).body.role).toBe('nurse');

    // Asking again changes nothing and adds no second audit row.
    expect((await owner.call(path, toNurse)).status).toBe(200);
    expect(await auditRows(w.a, 'clinic.staff_role_changed')).toEqual([
      {
        actor_user_id: w.a.ownerId,
        entity_type: 'membership',
        entity_id: w.a.doctorId,
        metadata: { from_role: 'doctor', to_role: 'nurse' },
      },
    ]);

    const backToDoctor = await owner.call(path, {
      method: 'PATCH',
      body: {
        role: 'doctor',
        doctor_profile: {
          registration_number: 'TEST-2',
          council: 'Test Medical Council',
          qualifications: ['MBBS'],
          specialty: null,
          signature_url: null,
        },
      },
    });
    expect(backToDoctor.status).toBe(200);
    const [m] = await s.control`
      SELECT role, jsonb_typeof(doctor_profile) AS kind FROM clinic_memberships
       WHERE clinic_id = ${w.a.clinicId} AND user_id = ${w.a.doctorId}`;
    expect(m).toEqual({ role: 'doctor', kind: 'object' });
  });

  it('the only owner cannot step down, leave, or be demoted by an invitation', async () => {
    const email = `owner-${w.a.ownerId}@example.test`;
    const owner = await signedIn(email);
    const path = `/api/settings/staff/members/${await memberId(w.a.clinicId, w.a.ownerId)}`;
    for (const res of [
      await owner.call(path, { method: 'PATCH', body: { role: 'nurse' } }),
      await owner.call(path, { method: 'DELETE' }),
      await owner.call('/api/settings/staff/invite', {
        body: { email, full_name: 'Test Owner', role: 'nurse' },
      }),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('LAST_OWNER');
    }
    expect((await owner.call('/api/settings')).body.role).toBe('owner');
  });

  it('with two owners, one can step down but not remove themselves', async () => {
    const coOwnerId = randomUUID();
    await s.control`INSERT INTO users (id, email, full_name)
                    VALUES (${coOwnerId}, ${`co-${coOwnerId}@example.test`}, 'Test Co-owner')`;
    await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role)
                    VALUES (${w.a.clinicId}, ${coOwnerId}, 'owner')`;
    const coOwner = await signedIn(`co-${coOwnerId}@example.test`);
    const path = `/api/settings/staff/members/${await memberId(w.a.clinicId, coOwnerId)}`;
    const left = await coOwner.call(path, { method: 'DELETE' });
    expect([left.status, left.body.code]).toEqual([409, 'SELF_REMOVAL']);
    const steppedDown = await coOwner.call(path, { method: 'PATCH', body: { role: 'nurse' } });
    expect(steppedDown.status).toBe(200);
    expect(await auditRows(w.a, 'clinic.staff_role_changed')).toHaveLength(1);
    // No longer an owner, so no more staff changes.
    expect((await coOwner.call(path, { method: 'DELETE' })).status).toBe(403);
  });
});

describe('who can manage staff', () => {
  it('a non-owner gets 403, and another clinic’s member is not found', async () => {
    const doctor = await signedIn(`doctor-${w.a.doctorId}@example.test`);
    const ownerA = await signedIn(`owner-${w.a.ownerId}@example.test`);
    const own = `/api/settings/staff/members/${await memberId(w.a.clinicId, w.a.ownerId)}`;
    const foreign = `/api/settings/staff/members/${await memberId(w.b.clinicId, w.b.doctorId)}`;
    for (const init of [{ method: 'DELETE' }, { method: 'PATCH', body: { role: 'nurse' } }]) {
      expect((await doctor.call(own, init)).status).toBe(403);
      expect((await ownerA.call(foreign, init)).status).toBe(404);
      // Naming the other clinic does not help: the owner of A has no membership there.
      expect((await ownerA.call(foreign, { ...init, ...inClinic(w.b.clinicId) })).status).toBe(403);
    }
    expect(await mirrorRole(w.b, w.b.doctorId)).toBe('doctor');
    expect(await auditRows(w.b, 'clinic.staff_removed')).toHaveLength(0);
  });
});

it('cancelling an invitation is recorded, without the invited person’s details', async () => {
  const owner = await signedIn(`owner-${w.a.ownerId}@example.test`);
  const [invite] = await s.control<{ id: string }[]>`
    SELECT id FROM clinic_invites WHERE clinic_id = ${w.a.clinicId} AND status = 'pending'`;
  const path = `/api/settings/staff/invites/${invite?.id}`;
  expect((await owner.call(path, { method: 'DELETE' })).status).toBe(200);
  expect((await owner.call(path, { method: 'DELETE' })).status).toBe(404);
  expect(await auditRows(w.a, 'clinic.staff_invite_revoked')).toEqual([
    {
      actor_user_id: w.a.ownerId,
      entity_type: 'invite',
      entity_id: invite?.id,
      metadata: { role: 'nurse' },
    },
  ]);
});

describe('"Multiple doctors" (T-186)', () => {
  const REFUSED = { status: 409, code: 'ADD_DOCTOR_OFF' };
  const profile = {
    registration_number: 'TEST-186',
    council: 'Test Medical Council',
    qualifications: ['MBBS'],
    specialty: null,
    signature_url: null,
  };
  const flip = async (enabled: boolean) => {
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
      VALUES (${w.a.clinicId}, 'multi-doctor', ${enabled}, 'override')
      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = EXCLUDED.enabled`;
    // The patient database keeps only the features that are on.
    await s.owner(w.a.target)`
      DELETE FROM clinic_docks_cache WHERE clinic_id = ${w.a.clinicId} AND dock_id = 'multi-doctor'`;
    if (enabled) {
      await s.owner(w.a.target)`
        INSERT INTO clinic_docks_cache (clinic_id, dock_id) VALUES (${w.a.clinicId}, 'multi-doctor')`;
    }
  };
  const newEmail = () => `t186-${randomUUID()}@example.test`;

  it('off refuses another doctor on every path, keeps those there, and on allows it again', async () => {
    await flip(true);
    const owner = await signedIn(`owner-${w.a.ownerId}@example.test`);
    const add = async (email: string, role = 'doctor') => {
      const { status, body } = await owner.call('/api/settings/staff/invite', {
        method: 'POST',
        body: {
          email,
          full_name: 'Test Person',
          role,
          ...(role === 'doctor' ? { doctor_profile: profile } : {}),
        },
      });
      return { status, code: body.code };
    };
    const early = newEmail();
    expect((await add(early)).status).toBeLessThan(300);

    await flip(false);
    expect(await add(newEmail())).toEqual(REFUSED);
    // Other staff are not touched by it, and the invitation from before can be corrected.
    const nurse = newEmail();
    await signedIn(nurse);
    expect((await add(nurse, 'nurse')).status).toBeLessThan(300);
    expect((await add(early)).status).toBeLessThan(300);

    const [n] = await s.control<{ id: string }[]>`SELECT id FROM users WHERE email = ${nurse}`;
    const toDoctor = async () => {
      const { status, body } = await owner.call(
        `/api/settings/staff/members/${await memberId(w.a.clinicId, n?.id ?? '')}`,
        { method: 'PATCH', body: { role: 'doctor', doctor_profile: profile } },
      );
      return { status, code: body.code };
    };
    expect(await toDoctor()).toEqual(REFUSED);

    // The doctor who is there still works, and the one invited before still gets in.
    const doctor = await signedIn(`doctor-${w.a.doctorId}@example.test`);
    expect((await doctor.call('/api/settings')).body.role).toBe('doctor');
    const invited = await signedIn(early);
    await invited.call('/api/me');
    const me = await invited.call('/api/settings');
    expect(me.body).toMatchObject({ ok: true, role: 'doctor' });

    await flip(true);
    expect((await toDoctor()).status).toBe(200);
  });

  it('counts an owner with their own registration as the one doctor', async () => {
    await flip(false);
    const owner = await signedIn(`owner-${w.a.ownerId}@example.test`);
    const own = () =>
      owner.call('/api/settings', {
        method: 'PUT',
        body: { owner_doctor_profile: profile },
      });
    const refused = await own();
    expect({ status: refused.status, code: refused.body.code }).toEqual(REFUSED);

    const path = `/api/settings/staff/members/${await memberId(w.a.clinicId, w.a.doctorId)}`;
    expect((await owner.call(path, { method: 'PATCH', body: { role: 'nurse' } })).status).toBe(200);
    expect((await own()).status).toBe(200);
    const back = await owner.call(path, {
      method: 'PATCH',
      body: { role: 'doctor', doctor_profile: profile },
    });
    expect({ status: back.status, code: back.body.code }).toEqual(REFUSED);
    // Their own details can still be corrected.
    expect((await own()).status).toBe(200);
  });
});
