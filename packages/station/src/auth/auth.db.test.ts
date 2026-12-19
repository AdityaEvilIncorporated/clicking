import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, DEV_DATABASE_URL, DB_ROLES } from '@clinic-os/db';
import { devRoleUrl } from '../../../db/src/dev';
import { buildWorld, ownerSql, type World } from '../../../db/test/world';
import {
  InMemoryTestOtpInbox,
  TestEmailOtpProvider,
  completeClinicOnboarding,
  createClinicAuth,
  getAuthenticatedContext,
  getClinicBootstrapState,
} from './index';

const TEST_DB_URL = (() => {
  const u = new URL(DEV_DATABASE_URL);
  u.pathname = '/clinic_os_test';
  return u.toString();
})();

const AUTH_URL = devRoleUrl(TEST_DB_URL, DB_ROLES.auth);
const APP_URL = devRoleUrl(TEST_DB_URL, DB_ROLES.app);

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(secret: string): Buffer {
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateTotp(secret: string): string {
  const key = decodeBase32(secret);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', key).update(buf).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const code =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    (((hmac[offset + 1] ?? 0) & 0xff) << 16) |
    (((hmac[offset + 2] ?? 0) & 0xff) << 8) |
    ((hmac[offset + 3] ?? 0) & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

const owner = ownerSql();
const authHandle = createDb(AUTH_URL, { max: 2 });
const appHandle = createDb(APP_URL, { max: 2 });
const otpInbox = new InMemoryTestOtpInbox();
let w: World;

const auth = createClinicAuth({
  authDb: authHandle.db,
  secret: 'test-better-auth-secret-32-chars-minimum',
  baseURL: 'http://127.0.0.1:8787',
  emailOtpProvider: new TestEmailOtpProvider(otpInbox),
  disableRateLimit: true,
});

beforeAll(async () => {
  w = await buildWorld(owner);
});

afterAll(async () => {
  await Promise.all([owner.end(), authHandle.sql.end(), appHandle.sql.end()]);
});

describe('Better Auth + self-onboarding against Postgres 16 (clinic_auth + clinic_app)', () => {
  it('signs up a new owner via Email OTP, enables admin TOTP 2FA, and creates an isolated clinic', async () => {
    const email = `new-owner-${Date.now()}@example.test`;

    // 1. Send sign-in OTP via Better Auth (writes to `verifications` as clinic_auth).
    const sendRes = await auth.handler(
      new Request('http://127.0.0.1:8787/api/auth/email-otp/send-verification-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, type: 'sign-in' }),
      }),
    );
    expect(sendRes.status).toBe(200);
    const otp = otpInbox.peek('email', email)?.otp;
    expect(otp).toMatch(/^\d{6}$/);

    // 2. Verify OTP and create user + session cookie.
    const verifyRes = await auth.handler(
      new Request('http://127.0.0.1:8787/api/auth/sign-in/email-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, otp }),
      }),
    );
    expect(verifyRes.status).toBe(200);
    const rawCookie = verifyRes.headers.get('set-cookie') ?? '';
    expect(rawCookie).toContain('better-auth.session_token');
    const cookieHeader = rawCookie
      .split(',')
      .map((c) => c.split(';')[0]?.trim())
      .filter(Boolean)
      .join('; ');

    // 3. Before onboarding, user is authenticated with 0 clinic memberships.
    const ctxBefore = await getAuthenticatedContext(
      auth,
      appHandle.db,
      new Headers({ cookie: cookieHeader }),
    );
    expect(ctxBefore).not.toBeNull();
    expect(ctxBefore?.memberships).toHaveLength(0);
    expect(ctxBefore?.user.id).toMatch(/^[0-9a-f-]{36}$/);

    // 4. Enable + verify TOTP 2FA (stores secret + backup codes in two_factors via clinic_auth).
    const enableRes = await auth.handler(
      new Request('http://127.0.0.1:8787/api/auth/two-factor/enable', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader,
        },
        body: JSON.stringify({}),
      }),
    );
    expect(enableRes.status).toBe(200);
    const enableBody = (await enableRes.json()) as { totpURI?: string; backupCodes?: string[] };
    expect(enableBody.totpURI).toContain('otpauth://totp/');
    expect(enableBody.backupCodes?.length).toBeGreaterThan(0);

    const secret = new URL(enableBody.totpURI ?? '').searchParams.get('secret') ?? '';
    expect(secret.length).toBeGreaterThan(8);

    const totpRes = await auth.handler(
      new Request('http://127.0.0.1:8787/api/auth/two-factor/verify-totp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: cookieHeader,
        },
        body: JSON.stringify({ code: generateTotp(secret) }),
      }),
    );
    expect(totpRes.status).toBe(200);

    // 5. Complete 3-minute onboarding as the new owner (via SECURITY DEFINER create_clinic_with_owner).
    const onboarded = await completeClinicOnboarding(
      appHandle.db,
      ctxBefore?.user.id ?? '',
      {
        clinic_name: 'Arogya Test Clinic',
        city: 'Bengaluru',
        state: 'Karnataka',
        data_region: 'ap-mumbai-1',
        practice_type: 'solo',
        phone: '+919000012399',
        doctor: {
          full_name: 'Dr. Test Ananya',
          qualifications: ['MBBS', 'MD'],
          registration_number: 'TEST-48291',
          council: 'Test Medical Council',
        },
        letterhead: {
          mode: 'blank',
          paper_size: 'A4',
          top_margin_mm: 28,
          bottom_margin_mm: 24,
        },
      },
    );
    expect(onboarded.clinic.name).toBe('Arogya Test Clinic');
    expect(onboarded.membership.role).toBe('owner');
    expect(onboarded.settings.letterhead.top_margin_mm).toBe(28);

    // 6. Session context now resolves the active clinic & owner role, and Clinic A/B stay hidden.
    const ctxAfter = await getAuthenticatedContext(
      auth,
      appHandle.db,
      new Headers({ cookie: cookieHeader }),
    );
    expect(ctxAfter?.activeClinicId).toBe(onboarded.clinic.id);
    expect(ctxAfter?.activeRole).toBe('owner');
    expect(ctxAfter?.user.two_factor_enabled).toBe(true);
    expect(ctxAfter?.memberships.some((m) => m.clinic_id === w.a.clinicId)).toBe(false);

    const bootstrap = await getClinicBootstrapState(
      appHandle.db,
      ctxAfter?.user.id ?? '',
      onboarded.clinic.id,
    );
    expect(bootstrap.clinic?.name).toBe('Arogya Test Clinic');
    expect(bootstrap.settings?.practice_type).toBe('solo');
  });
});
