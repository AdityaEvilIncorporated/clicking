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
import type { Role } from '@clinic-os/schemas';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './index';

/* T-170: who decides which computers may keep the day, through the real sign-in and both databases. */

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
const BASE = '/api/d/offline-use/computers';

let w: World;
const cookies = {} as Record<Role | 'ownerB', string>;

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
  return res.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
}
async function as(who: Role | 'ownerB', method: string, path: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: { origin: ORIGIN, cookie: cookies[who], 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const setDock = async (clinicId: string, on: boolean) => {
  await s.control`
    INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, reason)
    VALUES (${clinicId}, 'offline-use', ${on}, 'override', 'test')
    ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = ${on}`;
  await refreshMirror(s, clinicId);
};

beforeAll(async () => {
  w = await buildWorld(s);
  const id = randomUUID();
  await s.control`INSERT INTO users (id, email, full_name) VALUES (${id}, ${`r-${id}@example.test`}, 'Test Staff')`;
  await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role) VALUES (${w.a.clinicId}, ${id}, 'receptionist')`;
  await setDock(w.a.clinicId, true);
  await setDock(w.b.clinicId, true);
  cookies.receptionist = await signIn(`r-${id}@example.test`);
  cookies.owner = await signIn(`owner-${w.a.ownerId}@example.test`);
  cookies.ownerB = await signIn(`owner-${w.b.ownerId}@example.test`);
});
afterAll(async () => {
  await s.end();
});

describe('computers that keep the day', () => {
  it('reception asks, the owner decides, and a removed one stays removed', async () => {
    const asked = await as('receptionist', 'POST', BASE, { label: 'Front desk' });
    expect([asked.status, asked.body.computer.status]).toEqual([201, 'requested']);
    const { id } = asked.body.computer as { id: string };
    expect((await as('receptionist', 'POST', `${BASE}/${id}/approve`)).status).toBe(403);
    expect((await as('receptionist', 'GET', `${BASE}/${id}`)).body.computer.status).toBe(
      'requested',
    );

    expect((await as('owner', 'POST', `${BASE}/${id}/approve`)).body.computer.status).toBe(
      'approved',
    );
    expect((await as('receptionist', 'GET', BASE)).body).toMatchObject({
      clinic_id: w.a.clinicId,
      can_approve: false,
      computers: [{ id, label: 'Front desk', status: 'approved' }],
    });
    expect((await as('owner', 'POST', `${BASE}/${id}/remove`)).status).toBe(200);
    expect((await as('receptionist', 'GET', `${BASE}/${id}`)).body.computer.status).toBe('removed');
    expect((await as('owner', 'POST', `${BASE}/${id}/approve`)).status).toBe(404);
    expect((await as('owner', 'GET', BASE)).body.computers).toEqual([]);

    const log = await s.patient<{ action: string; metadata: unknown }[]>`
      SELECT action, metadata FROM audit_logs WHERE entity_id = ${id} ORDER BY occurred_at`;
    expect(log.map((l) => l.action)).toEqual([
      'offline_computer.requested',
      'offline_computer.approved',
      'offline_computer.removed',
    ]);
    expect(JSON.stringify(log)).not.toContain('Front desk');
  });

  it('an owner who adds one has approved it', async () => {
    const mine = await as('owner', 'POST', BASE, { label: 'Doctor’s table' });
    expect(mine.body.computer.status).toBe('approved');
    expect((await as('owner', 'POST', BASE, { label: ' ' })).status).toBe(400);
  });

  it('another clinic can neither see nor decide', async () => {
    const mine = await as('owner', 'POST', BASE, { label: 'Second desk' });
    const url = `${BASE}/${mine.body.computer.id as string}`;
    expect((await as('ownerB', 'GET', url)).status).toBe(404);
    expect((await as('ownerB', 'POST', `${url}/remove`)).status).toBe(404);
    expect((await as('ownerB', 'GET', BASE)).body.computers).toEqual([]);
    expect((await as('owner', 'GET', url)).body.computer.status).toBe('approved');
  });

  it('with the feature off, a computer hears it at once', async () => {
    const mine = await as('owner', 'POST', BASE, { label: 'Third desk' });
    await setDock(w.a.clinicId, false);
    const res = await as('owner', 'GET', `${BASE}/${mine.body.computer.id as string}`);
    expect([res.status, res.body.error]).toEqual([403, 'dock_not_enabled']);
    await setDock(w.a.clinicId, true);
  });
});
