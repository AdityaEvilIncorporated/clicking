import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import {
  asRole,
  attempt,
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
 * T-114 through the real API and both databases: registration details belong to one person. The
 * two-owner approval test is in rx-records.db.test.ts.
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

const DETAILS = {
  registration_number: 'TEST-70001',
  council: 'Test Medical Council',
  qualifications: ['MBBS', 'MD'],
  specialty: null,
};
const signedIn = async (email: string) => {
  const b = new Browser();
  await b.signIn(email);
  return b;
};
let owner: Browser;
let doctorMembership = '';

beforeAll(async () => {
  w = await buildWorld(s);
  owner = await signedIn(`owner-${w.a.ownerId}@example.test`);
  const [m] = await s.control`SELECT id FROM clinic_memberships
    WHERE clinic_id = ${w.a.clinicId} AND user_id = ${w.a.doctorId}`;
  doctorMembership = String(m?.id);
});
afterAll(async () => {
  await s.end();
});

const doctorRow = async () => {
  const [m] = await s.control`SELECT role, doctor_profile FROM clinic_memberships
    WHERE id = ${doctorMembership}`;
  return m as { role: string; doctor_profile: Record<string, unknown> };
};
const editDoctor = (b: Browser, body: object, id = doctorMembership) =>
  b.call(`/api/settings/staff/members/${id}/doctor`, { method: 'PUT', body });

describe('a doctor’s details, corrected by an owner', () => {
  it('changes them, keeps the role and the signature, and records what changed', async () => {
    const signature = 'https://example.test/signature.png';
    await s.control`UPDATE clinic_memberships
      SET doctor_profile = doctor_profile || ${s.control.json({ signature_url: signature })}
      WHERE id = ${doctorMembership}`;
    expect((await editDoctor(owner, DETAILS)).status).toBe(200);
    expect(await doctorRow()).toEqual({
      role: 'doctor',
      doctor_profile: { ...DETAILS, signature_url: signature },
    });
    const [log] = await s.patient`SELECT entity_id, metadata FROM audit_logs
      WHERE clinic_id = ${w.a.clinicId} AND action = 'clinic.doctor_details_changed'`;
    expect(log?.entity_id).toBe(w.a.doctorId);
    expect(String((log?.metadata as { changed: string }).changed)).toContain('registration_number');
    expect(JSON.stringify(log)).not.toContain('TEST-70001');
  });

  it('refuses everyone but this clinic’s owner, the placeholder, a blank and someone not a doctor', async () => {
    const before = await doctorRow();
    const doctor = await signedIn(`doctor-${w.a.doctorId}@example.test`);
    const ownerB = await signedIn(`owner-${w.b.ownerId}@example.test`);
    expect((await editDoctor(doctor, DETAILS)).status).toBe(403);
    expect((await editDoctor(ownerB, DETAILS)).status).toBe(404);
    for (const registration_number of ['PENDING-REG', 'pending-reg', ' ']) {
      expect((await editDoctor(owner, { ...DETAILS, registration_number })).status).toBe(400);
    }
    expect((await editDoctor(owner, { ...DETAILS, signature_url: null })).status).toBe(400);
    const [own] = await s.control`SELECT id FROM clinic_memberships
      WHERE clinic_id = ${w.a.clinicId} AND user_id = ${w.a.ownerId}`;
    expect((await editDoctor(owner, DETAILS, String(own?.id))).status).toBe(404);
    expect(await doctorRow()).toEqual(before);
  });
});

describe('the placeholder registration number', () => {
  it('is never stored again: not by an invite, a role change or an owner’s own details', async () => {
    const doctor_profile = {
      ...DETAILS,
      registration_number: 'PENDING-REG',
      signature_url: null,
    };
    const invite = (profile: object | null) =>
      owner.call('/api/settings/staff/invite', {
        body: {
          email: `new-${randomUUID()}@example.test`,
          full_name: 'Test New Doctor',
          role: 'doctor',
          doctor_profile: profile,
        },
      });
    expect((await invite(doctor_profile)).status).toBe(400);
    expect((await invite(null)).status).toBe(400);
    expect((await invite({ ...doctor_profile, registration_number: 'TEST-70002' })).status).toBe(
      201,
    );
    const role = await owner.call(`/api/settings/staff/members/${doctorMembership}`, {
      method: 'PATCH',
      body: { role: 'doctor', doctor_profile },
    });
    expect(role.status).toBe(400);
    const mine = await owner.call('/api/settings', {
      method: 'PUT',
      body: { owner_doctor_profile: doctor_profile },
    });
    expect(mine.status).toBe(400);
  });
});

describe('an owner’s own details', () => {
  it('the database lets an owner write their own row and nobody else’s', async () => {
    const insert = `INSERT INTO owner_registrations (clinic_id, user_id, doctor_profile)
                    VALUES ($1, $2, $3)`;
    const as = (userId: string, target: string) =>
      asRole(s.patientApp, { userId, clinicId: w.a.clinicId }, (q) =>
        attempt(q, insert, [w.a.clinicId, target, DETAILS]),
      );
    expect((await as(w.a.ownerId, randomUUID())).code).toBe('42501');
    expect((await as(w.a.doctorId, w.a.doctorId)).code).toBe('42501');
    const others = await asRole(
      s.patientApp,
      { userId: w.a.ownerId, clinicId: w.a.clinicId },
      (q) => attempt(q, `UPDATE owner_registrations SET doctor_profile = '{"x": 1}'`),
    );
    expect(others.count).toBe(0); // the seeded row belongs to an owner who left
    expect((await as(w.a.ownerId, w.a.ownerId)).ok).toBe(true);
  });

  it('the migration gives the old shared profile to its only saver, and to nobody when in doubt', async () => {
    const file = await readFile(
      new URL(
        '../../../packages/db/migrations/patient/0021_dock_settings_owner_registrations.sql',
        import.meta.url,
      ),
      'utf8',
    );
    // The statement exactly as shipped.
    const backfill = /INSERT INTO owner_registrations[\s\S]*?IS NOT NULL;/.exec(file)?.[0] ?? '';
    expect(backfill).not.toBe('');

    const [p1, p2] = [randomUUID(), randomUUID()];
    const signatureOf = (id: string) =>
      `https://api.example.test/api/settings/signature?key=clinics%2Fx%2Fsignatures%2F${id}-1.png`;
    const created = ['clinic.created', null] as const;
    const profileSaved = ['clinic.settings_updated', 'clinic,doctor_profile'] as const;
    const otherSaved = ['clinic.settings_updated', 'letterhead'] as const;
    type Entry = [string | null, readonly [string, string | null]];
    const cases: { log: Entry[]; signature: string | null; owner: string | null; kept: boolean }[] =
      [
        // Another owner who only saved the letterhead does not count.
        {
          log: [
            [p1, created],
            [p1, profileSaved],
            [p2, otherSaved],
          ],
          signature: signatureOf(p1),
          owner: p1,
          kept: true,
        },
        { log: [[p1, created]], signature: signatureOf(p2), owner: p1, kept: false },
        {
          log: [
            [p1, created],
            [p2, profileSaved],
          ],
          signature: null,
          owner: null,
          kept: false,
        },
        {
          log: [
            [p1, created],
            [null, profileSaved],
          ],
          signature: null,
          owner: null,
          kept: false,
        },
        { log: [[p1, otherSaved]], signature: null, owner: null, kept: false },
      ];

    await s.patient
      .begin(async (q) => {
        await q`DELETE FROM owner_registrations`;
        await q`UPDATE clinic_settings SET owner_doctor_profile = NULL`;
        for (const c of cases) {
          const clinicId = randomUUID();
          await q`INSERT INTO clinic_mirror SELECT (jsonb_populate_record(m, ${q.json({
            clinic_id: clinicId,
          })})).* FROM clinic_mirror m WHERE m.clinic_id = ${w.a.clinicId}`;
          await q`INSERT INTO clinic_settings (clinic_id, owner_doctor_profile)
                  VALUES (${clinicId}, ${q.json({ ...DETAILS, signature_url: c.signature })})`;
          for (const [actor, [action, sections]] of c.log) {
            await q`INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
                    VALUES (${clinicId}, ${actor}, ${action}, 'clinic', ${clinicId},
                            ${q.json(sections ? { sections } : {})})`;
          }
          await q.unsafe(backfill);
          const rows = await q`SELECT user_id, doctor_profile FROM owner_registrations
                                WHERE clinic_id = ${clinicId}`;
          expect(rows).toEqual(
            c.owner
              ? [
                  {
                    user_id: c.owner,
                    doctor_profile: { ...DETAILS, signature_url: c.kept ? c.signature : null },
                  },
                ]
              : [],
          );
          await q`UPDATE clinic_settings SET owner_doctor_profile = NULL`;
          await q`DELETE FROM owner_registrations`;
        }
        throw new Error('roll back');
      })
      .catch((err: unknown) => {
        if (!(err instanceof Error && err.message === 'roll back')) throw err;
      });
  });
});
