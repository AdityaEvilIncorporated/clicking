import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  AuthError,
  CompleteOnboardingSchema,
  OtpProviderNotConfiguredError,
  StubWhatsAppOtpProvider,
  TOTP_FRESH_MS,
  TestEmailOtpProvider,
  TestOtpInbox,
  UnconfiguredEmailOtpProvider,
  ADMIN_PERMISSIONS,
  assertAdmin,
  assertClinicRole,
  assertSuperAdmin,
  buildClinicSlug,
  extractCookieValue,
  generateNumericOtp,
  isTotpFresh,
  normalizeIndianPhone,
  requestedClinicId,
  type AuthenticatedContext,
} from './index';
import { redactAuthLog } from './better-auth';

const CLINIC = '00000000-0000-4000-8000-0000000000c1';
const ctx = (
  over: Partial<AuthenticatedContext['user']> = {},
  role: AuthenticatedContext['activeRole'] = 'owner',
  totpVerifiedAt: string | null = null,
): AuthenticatedContext => ({
  user: {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'u@example.test',
    full_name: 'Test',
    is_super_admin: false,
    two_factor_enabled: false,
    ...over,
  },
  memberships: [],
  activeClinicId: role ? CLINIC : null,
  activeRole: role,
  totp_verified_at: totpVerifiedAt,
});

describe('OTP providers (no logging, Worker-safe)', () => {
  it('generates uniform 6-digit codes', () => {
    const codes = new Set(Array.from({ length: 200 }, () => generateNumericOtp()));
    for (const c of codes) expect(c).toMatch(/^\d{6}$/);
    expect(codes.size).toBeGreaterThan(190);
    expect(() => generateNumericOtp(2)).toThrow(RangeError);
  });

  it('the test inbox records, consumes once and never logs', async () => {
    const spy = vi.spyOn(console, 'log');
    const err = vi.spyOn(console, 'error');
    const inbox = new TestOtpInbox();
    await new TestEmailOtpProvider(inbox).sendOtp({
      email: 'A@Example.test',
      otp: '123456',
      type: 'sign-in',
    });
    expect(inbox.take('email', 'a@example.test')?.otp).toBe('123456');
    expect(inbox.take('email', 'a@example.test')).toBeUndefined();
    expect(spy).not.toHaveBeenCalled();
    expect(err).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('unconfigured transports refuse with a fixed, PII-free error', async () => {
    await expect(new UnconfiguredEmailOtpProvider().sendOtp()).rejects.toBeInstanceOf(
      OtpProviderNotConfiguredError,
    );
    const wa = new StubWhatsAppOtpProvider();
    expect(wa.isConfigured()).toBe(false);
    await expect(wa.sendOtp()).rejects.toThrow('whatsapp OTP transport is not configured');
  });

  it('normalises Indian mobile numbers', () => {
    expect(normalizeIndianPhone('98765 43210')).toBe('+919876543210');
    expect(normalizeIndianPhone('919876543210')).toBe('+919876543210');
    expect(normalizeIndianPhone('+919876543210')).toBe('+919876543210');
  });
});

describe('Better Auth log redaction', () => {
  it('drops SQL params, emails and digit runs', () => {
    const msg =
      'Failed query: insert into "users" (...) values ($1)\nparams: x@example.test,123456';
    const out = redactAuthLog(msg);
    expect(out).not.toContain('example.test');
    expect(out).not.toContain('123456');
    expect(redactAuthLog('OTP 654321 for a@b.co')).toBe('OTP [n] for [email]');
  });
});

describe('session helpers', () => {
  it('reads the clinic from the header first, then the cookie, uuid only', () => {
    const h = new Headers({ cookie: `a=1; clinic_os_clinic_id=${CLINIC}` });
    expect(requestedClinicId(h)).toBe(CLINIC);
    h.set('x-clinic-id', 'not-a-uuid');
    expect(requestedClinicId(h)).toBeNull();
    expect(extractCookieValue('x=%E0%A4', 'x')).toBeNull();
  });

  it('assertClinicRole: 401 signed out, 403 no clinic / wrong role', () => {
    expect(() => assertClinicRole(null, ['owner'])).toThrow(AuthError);
    expect(() => assertClinicRole(ctx({}, null), ['owner'])).toThrow(/Select a clinic/);
    expect(() => assertClinicRole(ctx({}, 'receptionist'), ['doctor'])).toThrow(/role/);
    expect(assertClinicRole(ctx(), ['owner']).clinicId).toBe(CLINIC);
  });

  it('assertSuperAdmin requires the flag, TOTP 2FA, AND a fresh TOTP check within 12h', () => {
    expect(() => assertSuperAdmin(ctx())).toThrow(/Super admin/);
    try {
      assertSuperAdmin(ctx({ is_super_admin: true }));
      expect.unreachable();
    } catch (e) {
      expect((e as AuthError).code).toBe('TWO_FACTOR_REQUIRED');
    }
    // Session created before TOTP was enabled (totp_verified_at = null) is refused.
    try {
      assertSuperAdmin(ctx({ is_super_admin: true, two_factor_enabled: true }, 'owner', null));
      expect.unreachable();
    } catch (e) {
      expect((e as AuthError).code).toBe('TWO_FACTOR_REQUIRED');
    }
    // Stale TOTP check (> 12h ago) is refused.
    const now = Date.now();
    const stale = new Date(now - TOTP_FRESH_MS - 1000).toISOString();
    expect(isTotpFresh(stale, now)).toBe(false);
    try {
      assertSuperAdmin(
        ctx({ is_super_admin: true, two_factor_enabled: true }, 'owner', stale),
        now,
      );
      expect.unreachable();
    } catch (e) {
      expect((e as AuthError).code).toBe('TWO_FACTOR_REQUIRED');
    }
    const fresh = new Date(now - 60_000).toISOString();
    expect(isTotpFresh(fresh, now)).toBe(true);
    expect(
      assertSuperAdmin(ctx({ is_super_admin: true, two_factor_enabled: true }, 'owner', fresh), now)
        .userId,
    ).toBeTruthy();
  });

  it('assertAdmin lets each level do only its own part, with the same fresh TOTP check', () => {
    const now = Date.now();
    const fresh = new Date(now - 60_000).toISOString();
    const as = (admin_level: 'editor' | 'support' | null, at: string | null = fresh) =>
      ctx({ admin_level, two_factor_enabled: true }, 'owner', at);
    const allowed = (admin_level: 'editor' | 'support') =>
      (Object.keys(ADMIN_PERMISSIONS) as (keyof typeof ADMIN_PERMISSIONS)[]).filter((p) => {
        try {
          return assertAdmin(as(admin_level), p, now).level === admin_level;
        } catch {
          return false;
        }
      });
    expect(allowed('editor')).toEqual(['admin.open', 'content.draft']);
    expect(allowed('support')).toEqual([
      'admin.open',
      'clinics.view',
      'requests.view',
      'requests.decline',
      'support.view',
      'support.manage',
      'safety.view',
    ]);
    expect(() => assertAdmin(as(null), 'admin.open', now)).toThrow(/no admin access/);
    expect(() => assertAdmin(as('support', null), 'admin.open', now)).toThrow(/authenticator/);
    expect(() => assertSuperAdmin(as('support'), now)).toThrow(/Super admin/);
  });
});

describe('onboarding input', () => {
  it('builds a slug the clinics CHECK accepts', () => {
    expect(buildClinicSlug('Dr. Rao’s  Clinic!!', 'abc123')).toBe('dr-rao-s-clinic-abc123');
    expect(buildClinicSlug('डॉ क्लिनिक')).toMatch(/^clinic-[0-9a-f]{6}$/);
    expect(buildClinicSlug('x'.repeat(80))).toMatch(/^x{48}-[0-9a-f]{6}$/);
  });

  it('defaults letterhead/region and rejects unknown fields and bad phones', () => {
    const ok = CompleteOnboardingSchema.parse({ clinic_name: 'Test' });
    expect(ok).toMatchObject({ data_region: 'ap-mumbai-1', letterhead: { mode: 'blank' } });
    expect(() => CompleteOnboardingSchema.parse({ clinic_name: 'T', plan: 'pro' })).toThrow();
    expect(() => CompleteOnboardingSchema.parse({ clinic_name: 'T', phone: '12345' })).toThrow();
    expect(() =>
      CompleteOnboardingSchema.parse({ clinic_name: 'T', data_region: 'us-east-1' }),
    ).toThrow();
  });
});

describe('dependency graph (L-045)', () => {
  it('Better Auth and @clinic-os/db resolve the SAME drizzle-orm copy', () => {
    const fromDb = createRequire(import.meta.resolve('@clinic-os/db/client'));
    const fromAuth = createRequire(import.meta.resolve('better-auth/adapters/drizzle'));
    const adapter = createRequire(fromAuth.resolve('@better-auth/drizzle-adapter'));
    expect(realpathSync(adapter.resolve('drizzle-orm'))).toBe(
      realpathSync(fromDb.resolve('drizzle-orm')),
    );
  });
});
