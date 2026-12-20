import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryRateLimitStorage } from '@clinic-os/station/realtime';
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
 * T-009 end to end on the D-024 topology, through the real Hono app (the same code the Worker
 * runs; apps/api/test/workers-rls.db.test.ts repeats the sign-in inside workerd):
 * email OTP sign-up → session → onboarding (control plane function + patient DB settings/audit
 * via the router) → reception bootstrap; plus admin TOTP 2FA, clinic limits, retries and the
 * no-PII-in-logs rule. Synthetic emails only (example.test).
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
let w: World;
const logs: string[] = [];

/** A tiny cookie jar per simulated browser. */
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
  has(name: string): boolean {
    return [...this.jar.keys()].some((k) => k.endsWith(name));
  }
  async signIn(email: string) {
    const sent = await this.call('/api/auth/email-otp/send-verification-otp', {
      body: { email, type: 'sign-in' },
    });
    expect(sent.status).toBe(200);
    const code = inbox.take('email', email);
    expect(code?.otp).toMatch(/^\d{6}$/);
    return this.call('/api/auth/sign-in/email-otp', { body: { email, otp: code?.otp } });
  }
}

function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of input.replace(/=+$/, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new Error('bad base32');
    bits += v.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s), as an authenticator app computes it. */
function totp(secretB32: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = createHmac('sha1', base32Decode(secretB32)).update(counter).digest();
  const off = (h[h.length - 1] ?? 0) & 0xf;
  const code = ((h.readUInt32BE(off) & 0x7fffffff) % 1_000_000).toString();
  return code.padStart(6, '0');
}

const onboardingBody = (name: string) => ({
  clinic_name: name,
  city: 'Pune',
  state: 'Maharashtra',
  data_region: 'ap-mumbai-1',
  practice_type: 'solo',
  phone: '+919000012345',
  doctor: {
    full_name: 'Dr Test Synthetic',
    registration_number: 'TEST-12345',
    council: 'Test Medical Council',
    qualifications: ['MBBS'],
    specialty: null,
    signature_url: null,
  },
  letterhead: { mode: 'preprinted', paper_size: 'A4', top_margin_mm: 40, bottom_margin_mm: 24 },
});

beforeAll(async () => {
  w = await buildWorld(s);
  for (const fn of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, fn).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
});

afterAll(async () => {
  vi.restoreAllMocks();
  await s.end();
});

describe('T-009: new owner signs up, sets up the clinic, lands on an empty reception', () => {
  const email = `owner-${randomUUID()}@example.test`;
  const b = new Browser();
  let clinicId = '';

  it('signs up with an email OTP (no password) and gets a session', async () => {
    const res = await b.signIn(email);
    expect(res.status).toBe(200);
    expect(b.has('session_token')).toBe(true);
    const me = await b.call('/api/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
    expect(me.body.memberships).toEqual([]);
    expect(me.body.activeClinicId).toBeNull();
    // Stored in the control plane by Better Auth as clinic_auth, with a uuid id.
    const [u] =
      await s.control`SELECT id, email_verified, is_super_admin FROM users WHERE email = ${email}`;
    expect(u?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(u?.email_verified).toBe(true);
    expect(u?.is_super_admin).toBe(false);
  });

  it('a wrong OTP is refused and gives no session', async () => {
    const other = new Browser();
    const e = `wrong-${randomUUID()}@example.test`;
    await other.call('/api/auth/email-otp/send-verification-otp', {
      body: { email: e, type: 'sign-in' },
    });
    const code = inbox.take('email', e)?.otp ?? '000000';
    const bad = code === '000000' ? '111111' : '000000';
    const res = await other.call('/api/auth/sign-in/email-otp', { body: { email: e, otp: bad } });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(other.has('session_token')).toBe(false);
  });

  it('completes onboarding: control plane clinic + owner, patient DB settings + audit', async () => {
    const res = await b.call('/api/onboarding/complete', {
      body: onboardingBody('Test Clinic Onboard'),
    });
    expect(res.status).toBe(201);
    clinicId = res.body.clinic.id;
    expect(res.body.membership.role).toBe('owner');
    expect(res.body.clinic.slug).toMatch(/^test-clinic-onboard-[0-9a-f]{6}$/);

    const [m] = await s.control`
      SELECT m.role, m.doctor_profile, u.full_name FROM clinic_memberships m
      JOIN users u ON u.id = m.user_id WHERE m.clinic_id = ${clinicId}`;
    expect(m).toMatchObject({
      role: 'owner',
      doctor_profile: null,
      full_name: 'Dr Test Synthetic',
    });
    const subs =
      await s.control`SELECT status FROM clinic_subscriptions WHERE clinic_id = ${clinicId}`;
    expect(subs.map((r) => r.status)).toEqual(['active']);
    // The mirror picked the clinic up: control version synced to the patient DB.
    const [sync] =
      await s.control`SELECT version, synced_version FROM clinic_sync_state WHERE clinic_id = ${clinicId}`;
    expect(Number(sync?.version)).toBeGreaterThan(1);
    const [mirror] =
      await s.patient`SELECT version FROM clinic_mirror WHERE clinic_id = ${clinicId}`;
    expect(Number(mirror?.version)).toBe(Number(sync?.version));
    const members =
      await s.patient`SELECT role FROM clinic_members_cache WHERE clinic_id = ${clinicId}`;
    expect(members.map((r) => r.role)).toEqual(['owner']);

    const [st] = await s.patient`
      SELECT practice_type, phone, letterhead, owner_doctor_profile,
             jsonb_typeof(letterhead) AS lt FROM clinic_settings WHERE clinic_id = ${clinicId}`;
    expect(st?.lt).toBe('object'); // L-024: not a double-encoded string
    expect(st?.letterhead).toMatchObject({ mode: 'preprinted', top_margin_mm: 40 });
    expect(st?.owner_doctor_profile).toMatchObject({ registration_number: 'TEST-12345' });
    const audit = await s.patient`
      SELECT action, metadata FROM audit_logs WHERE clinic_id = ${clinicId}`;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'clinic.created',
      metadata: { data_region: 'ap-mumbai-1' },
    });
  });

  it('lands on an empty reception (bootstrap via the clinic cookie)', async () => {
    const res = await b.call('/api/clinic/bootstrap');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      role: 'owner',
      queueCount: 0,
      clinic: { id: clinicId, name: 'Test Clinic Onboard' },
      settings: { practice_type: 'solo', phone: '+919000012345' },
    });
  });

  it('the session middleware hands docks the verified clinic context', async () => {
    const res = await b.call('/api/docks');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.enabled)).toBe(true);
  });

  it('a retry with clinic_id finishes the same clinic without a second audit row', async () => {
    const res = await b.call('/api/onboarding/complete', {
      body: {
        ...onboardingBody('Test Clinic Onboard'),
        clinic_id: clinicId,
        practice_type: 'polyclinic',
      },
    });
    expect(res.status).toBe(201);
    expect(res.body.clinic.id).toBe(clinicId);
    const [st] =
      await s.patient`SELECT practice_type FROM clinic_settings WHERE clinic_id = ${clinicId}`;
    expect(st?.practice_type).toBe('polyclinic');
    const [n] = await s.patient`
      SELECT count(*)::int AS n FROM audit_logs WHERE clinic_id = ${clinicId} AND action = 'clinic.created'`;
    expect(n?.n).toBe(1);
  });

  it("another user can't finish, select or read someone else's clinic", async () => {
    const intruder = new Browser();
    await intruder.signIn(`intruder-${randomUUID()}@example.test`);
    const retry = await intruder.call('/api/onboarding/complete', {
      body: { ...onboardingBody('Hijack'), clinic_id: clinicId },
    });
    expect(retry.status).toBe(403);
    const sel = await intruder.call('/api/workspaces/select', { body: { clinic_id: clinicId } });
    expect(sel.status).toBe(403);
    const boot = await intruder.call('/api/clinic/bootstrap', {
      headers: { 'x-clinic-id': clinicId },
    });
    expect(boot.status).toBe(403);
    expect(boot.body.code).toBe('CLINIC_REQUIRED');
    // A clinic it is not a member of, by header: no active clinic, so no clinic context.
    const forged = await intruder.call('/api/clinic/bootstrap', {
      headers: { 'x-clinic-id': w.a.clinicId },
    });
    expect(forged.status).toBe(403);
    expect(forged.body.code).toBe('CLINIC_REQUIRED');
  });

  it('caps self-onboarding at 3 owned clinics per account', async () => {
    const owner = new Browser();
    await owner.signIn(`multi-${randomUUID()}@example.test`);
    for (const n of [1, 2, 3]) {
      const ok = await owner.call('/api/onboarding/complete', {
        body: onboardingBody(`Test Multi ${n}`),
      });
      expect(ok.status).toBe(201);
    }
    const fourth = await owner.call('/api/onboarding/complete', {
      body: onboardingBody('Test Multi 4'),
    });
    expect(fourth.status).toBe(409);
    expect(fourth.body.code).toBe('CLINIC_LIMIT');
  });

  it('without a session: 401 everywhere, docks fail closed', async () => {
    const anon = new Browser();
    expect((await anon.call('/api/me')).status).toBe(401);
    expect((await anon.call('/api/clinic/bootstrap')).status).toBe(401);
    expect(
      (await anon.call('/api/onboarding/complete', { body: onboardingBody('Nope') })).status,
    ).toBe(401);
  });

  it('rejects invalid onboarding input with a field path, not the input', async () => {
    const res = await b.call('/api/onboarding/complete', {
      body: { ...onboardingBody('X'), phone: '98765-SECRET' },
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain('SECRET');
  });
});

describe('T-009: super admin TOTP 2FA is mandatory', () => {
  const email = `admin-${randomUUID()}@example.test`;
  const b = new Browser();
  let secret = '';

  it('a super admin without 2FA is refused', async () => {
    await b.signIn(email);
    await s.control`UPDATE users SET is_super_admin = true WHERE email = ${email}`;
    const res = await b.call('/api/admin/whoami');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TWO_FACTOR_REQUIRED');
  });

  it('enrols TOTP (passwordless) and then passes the gate', async () => {
    const en = await b.call('/api/auth/two-factor/enable', { body: {} });
    expect(en.status).toBe(200);
    const uri = String(en.body.totpURI);
    secret = new URL(uri).searchParams.get('secret') ?? '';
    expect(secret).toMatch(/^[A-Z2-7]+=*$/);
    const ver = await b.call('/api/auth/two-factor/verify-totp', { body: { code: totp(secret) } });
    expect(ver.status).toBe(200);
    const [u] = await s.control`
      SELECT u.two_factor_enabled, t.secret FROM users u JOIN two_factors t ON t.user_id = u.id
      WHERE u.email = ${email}`;
    expect(u?.two_factor_enabled).toBe(true);
    expect(u?.secret).not.toContain(secret); // stored encrypted
    expect((await b.call('/api/admin/whoami')).status).toBe(200);
  });

  it('an email OTP alone no longer signs this account in: TOTP is required', async () => {
    const fresh = new Browser();
    const res = await fresh.signIn(email);
    expect(res.status).toBe(200);
    expect(res.body.twoFactorRedirect).toBe(true);
    expect(fresh.has('session_token')).toBe(false);
    expect((await fresh.call('/api/me')).status).toBe(401);
    const bad = await fresh.call('/api/auth/two-factor/verify-totp', { body: { code: '000000' } });
    expect(bad.status).toBe(401);
    const ok = await fresh.call('/api/auth/two-factor/verify-totp', {
      body: { code: totp(secret) },
    });
    expect(ok.status).toBe(200);
    expect(fresh.has('session_token')).toBe(true);
    expect((await fresh.call('/api/admin/whoami')).status).toBe(200);
  });

  it('a normal (non-admin) user is refused at the admin gate', async () => {
    const u = new Browser();
    await u.signIn(`plain-${randomUUID()}@example.test`);
    const res = await u.call('/api/admin/whoami');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });
});

describe('T-009: privacy', () => {
  it('logged nothing with an email address or an OTP code', () => {
    const joined = logs.join('\n');
    expect(joined).not.toMatch(/@example\.test/);
    expect(joined).not.toMatch(/\b\d{6}\b/);
  });

  it('the test OTP route exists only with the test provider', async () => {
    const prod = createApp({
      databases: {
        controlUrl: CONTROL_APP_URL,
        defaultPatientUrl: PATIENT_APP_URL,
        encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
        authUrl: CONTROL_AUTH_URL,
      },
      authEnv: {
        BETTER_AUTH_SECRET: 'test-only-secret-not-used-anywhere-else-0123456789',
        APP_ENV: 'production',
      },
    });
    const res = await prod.request('/api/auth/test-otp?recipient=x@example.test');
    expect(res.status).toBe(404);
    // Without a mail transport, asking for a code fails closed (no code is created or shown).
    const send = await prod.request('/api/auth/email-otp/send-verification-otp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:8787' },
      body: JSON.stringify({ email: `nomail-${randomUUID()}@example.test`, type: 'sign-in' }),
    });
    expect(send.status).toBe(503);
    expect(await send.json()).toMatchObject({ code: 'OTP_NOT_CONFIGURED' });
  });

  it('refuses AUTH_OTP_PROVIDER=test in production', async () => {
    const bad = createApp({
      authEnv: {
        BETTER_AUTH_SECRET: 'test-only-secret-not-used-anywhere-else-0123456789',
        APP_ENV: 'production',
        AUTH_OTP_PROVIDER: 'test',
      },
    });
    const res = await bad.request('/api/me');
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({
      code: 'AUTH_MISCONFIGURED',
      error: 'test_otp_in_production',
    });
  });
});

describe('T-031: auth hardening (distributed rate limits & fresh TOTP)', () => {
  it('enforces OTP-send and sign-in rate limits across separate app instances via shared realtime storage', async () => {
    const sharedStorage = createMemoryRateLimitStorage();
    const sharedInbox = new TestOtpInbox();
    const makeApp = () =>
      createApp({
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
          APP_ENV: 'development',
          AUTH_OTP_PROVIDER: 'test',
        },
        testInbox: sharedInbox,
        rateLimit: { enabled: true, storage: sharedStorage },
      });

    const app1 = makeApp();
    const app2 = makeApp();
    const ip = '198.51.100.42';
    const rlEmail = `rl-${randomUUID()}@example.test`;

    // 3 OTP sends across two separate isolates pass; the 4th is rate-limited (429).
    for (const target of [app1, app2, app1]) {
      const r = await target.request('/api/auth/email-otp/send-verification-otp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          'cf-connecting-ip': ip,
        },
        body: JSON.stringify({ email: rlEmail, type: 'sign-in' }),
      });
      expect(r.status).toBe(200);
    }
    const fourthSend = await app2.request('/api/auth/email-otp/send-verification-otp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        'cf-connecting-ip': ip,
      },
      body: JSON.stringify({ email: rlEmail, type: 'sign-in' }),
    });
    expect(fourthSend.status).toBe(429);

    // 3 sign-in attempts across app1/app2 hit the shared limit on the 4th.
    const signInIp = '198.51.100.43';
    for (const target of [app1, app2, app1]) {
      const r = await target.request('/api/auth/sign-in/email-otp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          'cf-connecting-ip': signInIp,
        },
        body: JSON.stringify({ email: rlEmail, otp: '000000' }),
      });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(429);
    }
    const fourthSignIn = await app2.request('/api/auth/sign-in/email-otp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        'cf-connecting-ip': signInIp,
      },
      body: JSON.stringify({ email: rlEmail, otp: '000000' }),
    });
    expect(fourthSignIn.status).toBe(429);
  });

  it('requires a fresh TOTP check on THIS session for admin routes and /two-factor/disable', async () => {
    const email = `fresh-admin-${randomUUID()}@example.test`;
    const preTotpBrowser = new Browser();
    const enrolBrowser = new Browser();

    // 1. User gets session S1 before TOTP is enabled.
    await preTotpBrowser.signIn(email);
    await s.control`UPDATE users SET is_super_admin = true WHERE email = ${email}`;

    // 2. User enables + verifies TOTP in a second session S2.
    await enrolBrowser.signIn(email);
    const en = await enrolBrowser.call('/api/auth/two-factor/enable', { body: {} });
    expect(en.status).toBe(200);
    const secret = new URL(String(en.body.totpURI)).searchParams.get('secret') ?? '';
    const ver = await enrolBrowser.call('/api/auth/two-factor/verify-totp', {
      body: { code: totp(secret) },
    });
    expect(ver.status).toBe(200);

    // S2 has a fresh TOTP verification, so /api/admin/whoami succeeds.
    expect((await enrolBrowser.call('/api/admin/whoami')).status).toBe(200);

    // S1 was created BEFORE TOTP was enabled (totp_verified_at is NULL) → refused everywhere!
    const preAdmin = await preTotpBrowser.call('/api/admin/whoami');
    expect(preAdmin.status).toBe(403);
    expect(preAdmin.body.code).toBe('TWO_FACTOR_REQUIRED');

    const preDisable = await preTotpBrowser.call('/api/auth/two-factor/disable', { body: {} });
    expect(preDisable.status).toBe(403);

    // 3. Age S2's totp_verified_at past 12 hours → refused until re-verified!
    await s.control`
      UPDATE sessions SET totp_verified_at = now() - interval '13 hours'
       WHERE user_id = (SELECT id FROM users WHERE email = ${email})`;

    const staleAdmin = await enrolBrowser.call('/api/admin/whoami');
    expect(staleAdmin.status).toBe(403);
    expect(staleAdmin.body.code).toBe('TWO_FACTOR_REQUIRED');

    const staleDisable = await enrolBrowser.call('/api/auth/two-factor/disable', { body: {} });
    expect(staleDisable.status).toBe(403);

    // 4. Re-verifying TOTP refreshes totp_verified_at and restores admin + disable access.
    const reVerify = await enrolBrowser.call('/api/auth/two-factor/verify-totp', {
      body: { code: totp(secret) },
    });
    expect(reVerify.status).toBe(200);
    expect((await enrolBrowser.call('/api/admin/whoami')).status).toBe(200);

    const okDisable = await enrolBrowser.call('/api/auth/two-factor/disable', { body: {} });
    expect(okDisable.status).toBe(200);
  });
});
