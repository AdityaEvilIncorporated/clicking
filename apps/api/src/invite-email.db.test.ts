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
import { TestEmailOtpProvider, TestOtpInbox, type PlainEmail } from '@clinic-os/station/auth';
import { IntegrationRegistry } from '@clinic-os/station/integrations';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './index';

/* T-126: invitation emails from the clinic's Settings, with a provider that only pretends. */

const s = openStack();
const inbox = new TestOtpInbox();
const ORIGIN = 'http://localhost:5173';

/** How the pretend provider answers an invitation. Sign-in codes always work. */
let answer: 'accept' | 'refuse' | 'not set up' = 'accept';
let sent: PlainEmail[] = [];
class PretendProvider extends TestEmailOtpProvider {
  override async sendPlain(mail: PlainEmail) {
    if (answer === 'refuse') throw new Error('refused');
    sent.push(mail);
  }
  override isConfigured() {
    return answer !== 'not set up';
  }
}
class PretendRegistry extends IntegrationRegistry {
  override async resolveEmailOtpProvider() {
    return {
      provider: new PretendProvider(inbox),
      meta: {
        kind: 'email',
        providerId: 'dev_display',
        source: 'env',
        dataMode: 'synthetic',
      } as const,
    };
  }
}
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
    WEB_ORIGIN: `https://clinic.example.test,${ORIGIN}`,
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
  },
  testInbox: inbox,
  storage: createMemoryStorage(),
  integrationRegistry: new PretendRegistry(),
});

type Cookies = string;
async function call(cookie: Cookies, method: string, path: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body: json, res };
}
async function signIn(email: string): Promise<Cookies> {
  await call('', 'POST', '/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' });
  const otp = inbox.take('email', email)?.otp;
  const { res, status } = await call('', 'POST', '/api/auth/sign-in/email-otp', { email, otp });
  expect(status).toBe(200);
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

let w: World;
let owner: Cookies;
let email: string;
const guest = () => `t126-${randomUUID()}@example.test`;
const invite = (to = email, role = 'receptionist') =>
  call(owner, 'POST', '/api/settings/staff/invite', { email: to, full_name: 'Test Desk', role });
const sendAgain = (id: unknown) =>
  call(owner, 'POST', `/api/settings/staff/invites/${String(id)}/send`);
/** Moves this person's earlier emails back in time. */
const pass = (minutes: number) =>
  s.control`UPDATE clinic_invite_emails SET started_at = started_at - ${`${minutes} minutes`}::interval
             WHERE clinic_id = ${w.a.clinicId}`;
const emailedAt = async (to = email) =>
  (await s.control`SELECT emailed_at FROM clinic_invites WHERE email = ${to}`)[0]
    ?.emailed_at as Date | null;
const audit = async () =>
  s.patient<{ action: string; metadata: Record<string, unknown> }[]>`
    SELECT action, metadata FROM audit_logs
     WHERE clinic_id = ${w.a.clinicId} AND action LIKE 'clinic.staff_invite%'
     ORDER BY occurred_at, id`;

beforeAll(async () => {
  w = await buildWorld(s);
  owner = await signIn(`owner-${w.a.ownerId}@example.test`);
});
beforeEach(async () => {
  answer = 'accept';
  sent = [];
  email = guest();
  await s.control`DELETE FROM clinic_invite_emails WHERE clinic_id = ${w.a.clinicId}`;
});
afterAll(async () => {
  await s.end();
});

describe('inviting someone', () => {
  it('sends one email with the clinic site’s address, and records it without the address', async () => {
    const before = (await audit()).length;
    const res = await invite();
    expect([res.status, res.body.outcome, res.body.mail]).toEqual([201, 'invited', 'sent']);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(email);
    expect(sent[0]?.text).toContain('Sign in at: https://clinic.example.test\n');
    expect(sent[0]?.text).toContain('as a receptionist');
    expect(sent[0]?.text.replace(email, '')).not.toMatch(/\d{6}/);
    expect(await emailedAt()).not.toBeNull();
    const rows = (await audit()).slice(before);
    expect(rows).toEqual([
      {
        action: 'clinic.staff_invited',
        metadata: { role: 'receptionist', outcome: 'invited', mail: 'sending' },
      },
    ]);
  });

  it('keeps the invitation and says so when the provider refuses, and logs nothing', async () => {
    const logs = (['log', 'info', 'warn', 'error'] as const).map((k) =>
      vi.spyOn(console, k).mockImplementation(() => undefined),
    );
    answer = 'refuse';
    const res = await invite();
    expect([res.status, res.body.mail]).toEqual([201, 'failed']);
    expect(await emailedAt()).toBeNull();
    expect((await audit()).at(-1)?.action).toBe('clinic.staff_invite_email_failed');
    for (const log of logs) {
      expect(JSON.stringify(log.mock.calls)).not.toContain('@example.test');
      log.mockRestore();
    }

    // The invitation still works: "Send again" a minute later.
    answer = 'accept';
    expect((await sendAgain(res.body.invite_id)).body.mail).toBe('wait');
    await pass(1.1);
    expect((await sendAgain(res.body.invite_id)).body).toEqual({ ok: true, mail: 'sent' });
    expect(await emailedAt()).not.toBeNull();
    expect((await audit()).at(-1)).toEqual({
      action: 'clinic.staff_invite_emailed',
      metadata: { role: 'receptionist' },
    });
  });

  it('keeps the invitation when no provider is set up, and counts nothing', async () => {
    answer = 'not set up';
    const res = await invite();
    expect([res.status, res.body.mail]).toEqual([201, 'not_set_up']);
    answer = 'accept';
    expect((await sendAgain(res.body.invite_id)).body.mail).toBe('sent');
  });

  it('adds someone with an account at once and tells them', async () => {
    await s.control`INSERT INTO users (id, email, full_name)
      VALUES (${randomUUID()}, ${email}, 'Test Known')`;
    const res = await invite();
    expect([res.body.outcome, res.body.mail]).toEqual(['member', 'sent']);
    expect(sent[0]?.subject).toMatch(/^You were added to /);
    expect(sent[0]?.text).toContain('Hello Test Known,');
  });
});

describe('Send again', () => {
  it('is limited to once a minute and five a day, also for two at the same moment', async () => {
    const id = (await invite()).body.invite_id;
    for (let i = 0; i < 4; i++) {
      await pass(1.1);
      const both = await Promise.all([sendAgain(id), sendAgain(id)]);
      // The fourth one here is the fifth of the day.
      expect(both.map((r) => r.body.mail).sort()).toEqual(
        i < 3 ? ['sent', 'wait'] : ['limit', 'sent'],
      );
    }
    await pass(1.1);
    expect((await sendAgain(id)).body.mail).toBe('limit');
    expect(sent).toHaveLength(5);

    // Cancelling and inviting again is no way round it.
    await call(owner, 'DELETE', `/api/settings/staff/invites/${String(id)}`);
    const again = await invite();
    expect([again.status, again.body.mail]).toEqual([201, 'limit']);
    await pass(24 * 60);
    expect((await sendAgain(again.body.invite_id)).body.mail).toBe('sent');
  });

  it('stops at 30 a day for one clinic, so sign-in codes keep their share', async () => {
    await s.control`INSERT INTO clinic_invite_emails (clinic_id, email)
      SELECT ${w.a.clinicId}, 'x' || n || '@example.test' FROM generate_series(1, 30) n`;
    expect((await invite()).body.mail).toBe('limit');
  });

  it('works only for a waiting invitation of this clinic', async () => {
    const id = (await invite()).body.invite_id;
    await pass(1.1);
    await call(owner, 'DELETE', `/api/settings/staff/invites/${String(id)}`);
    expect((await sendAgain(id)).status).toBe(404);
    const [other] = await s.control<{ id: string }[]>`
      INSERT INTO clinic_invites (clinic_id, email, full_name, role, invited_by)
      VALUES (${w.b.clinicId}, ${guest()}, 'Test Other', 'nurse', ${w.b.ownerId}) RETURNING id`;
    expect((await sendAgain(other?.id)).status).toBe(404);
    expect(sent).toHaveLength(1);
  });

  it('the database refuses anyone but the clinic’s owner, and hides the counts', async () => {
    const id = (await invite()).body.invite_id as string;
    const doctor = { userId: w.a.doctorId, clinicId: w.a.clinicId };
    const as = async (who: { userId: string; clinicId: string }, run: string) =>
      s.controlApp.begin(async (q) => {
        await q`SELECT set_config('app.user_id', ${who.userId}, true),
                       set_config('app.clinic_id', ${who.clinicId}, true)`;
        return q.unsafe(run);
      });
    const start = `SELECT * FROM app.start_invite_email('${w.a.clinicId}', '${id}', NULL)`;
    await expect(as(doctor, start)).rejects.toThrow(/owner/);
    await expect(as({ userId: w.b.ownerId, clinicId: w.b.clinicId }, start)).rejects.toThrow(
      /owner/,
    );
    const mine = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    await expect(as(mine, 'SELECT * FROM clinic_invite_emails')).rejects.toThrow(/permission/);
    for (const fn of [
      `app.sign_out_without_clinic('${w.a.doctorId}')`,
      `app.name_new_user('${w.a.doctorId}', 'x')`,
    ]) {
      await expect(as(mine, `SELECT ${fn}`)).rejects.toThrow(/super admin/);
    }
  });
});

it('everyone can change their own name, and only their own', async () => {
  const doctor = await signIn(`doctor-${w.a.doctorId}@example.test`);
  const save = (full_name: string) => call(doctor, 'PUT', '/api/settings/my-name', { full_name });
  expect((await save('  Test Renamed ')).body).toEqual({ ok: true, full_name: 'Test Renamed' });
  expect((await save('   ')).status).toBe(400);
  const names = await s.control`
    SELECT id FROM users WHERE full_name = 'Test Renamed' AND id IN (${w.a.doctorId}, ${w.a.ownerId})`;
  expect([...names]).toEqual([{ id: w.a.doctorId }]);
  const rows = await s.patient`SELECT metadata FROM audit_logs
    WHERE clinic_id = ${w.a.clinicId} AND action = 'clinic.own_name_changed'`;
  expect([...rows]).toEqual([{ metadata: { role: 'doctor' } }]);
});
