import { describe, expect, it } from 'vitest';
import { createDb } from '@clinic-os/db';
import { ClinicSchema } from '@clinic-os/schemas';
import {
  AuthError,
  CompleteOnboardingSchema,
  InMemoryTestOtpInbox,
  StubWhatsAppOtpProvider,
  TestEmailOtpProvider,
  assertClinicRole,
  assertSuperAdmin,
  buildClinicSlug,
  createClinicAuth,
  extractCookieValue,
  generateNumericOtp,
  normalizeIndianPhone,
  type AuthenticatedContext,
} from './index';

describe('OTP providers & test inbox', () => {
  it('captures email OTPs in memory without logging', async () => {
    const inbox = new InMemoryTestOtpInbox();
    const emailProvider = new TestEmailOtpProvider(inbox);
    expect(emailProvider.isConfigured()).toBe(true);
    await emailProvider.sendOtp({
      email: 'Doctor.Test@Example.Test',
      otp: '482910',
      type: 'sign-in',
    });
    const captured = inbox.peek('email', 'doctor.test@example.test');
    expect(captured).toMatchObject({
      channel: 'email',
      recipient: 'Doctor.Test@Example.Test',
      otp: '482910',
      purpose: 'sign-in',
    });
    inbox.clear();
    expect(inbox.peek('email', 'doctor.test@example.test')).toBeUndefined();
  });

  it('stubs WhatsApp OTP behind the WhatsAppOtpProvider interface', async () => {
    const inbox = new InMemoryTestOtpInbox();
    const wa = new StubWhatsAppOtpProvider(inbox);
    expect(wa.isConfigured()).toBe(false);
    const otp = generateNumericOtp(6);
    expect(otp).toMatch(/^\d{6}$/);
    const res = await wa.sendOtp({
      phone: '+919000012345',
      otp,
      clinicName: 'Test Clinic',
    });
    expect(res.status).toBe('stubbed');
    expect(res.providerMessageId).toMatch(/^stub-/);
    expect(inbox.peek('whatsapp', '+919000012345')?.otp).toBe(otp);
  });
});

describe('onboarding schemas & helpers', () => {
  it('normalizes Indian mobile numbers to E.164', () => {
    expect(normalizeIndianPhone('98201 44120')).toBe('+919820144120');
    expect(normalizeIndianPhone('+91 98201-44120')).toBe('+919820144120');
    expect(normalizeIndianPhone('919820144120')).toBe('+919820144120');
  });

  it('generates ClinicSchema-compliant kebab-case slugs', () => {
    const slug = buildClinicSlug('Arogya Care Clinic (Indiranagar)', 'ab12cd');
    expect(slug).toBe('arogya-care-clinic-indiranagar-ab12cd');
    expect(ClinicSchema.shape.slug.safeParse(slug).success).toBe(true);
    const fallbackSlug = buildClinicSlug('---', 'ff0011');
    expect(ClinicSchema.shape.slug.safeParse(fallbackSlug).success).toBe(true);
  });

  it('rejects non-India data regions and out-of-range letterhead margins', () => {
    expect(
      CompleteOnboardingSchema.safeParse({
        clinic_name: 'Test Clinic',
        data_region: 'us-east-1',
      }).success,
    ).toBe(false);

    expect(
      CompleteOnboardingSchema.safeParse({
        clinic_name: 'Test Clinic',
        letterhead: { mode: 'blank', paper_size: 'A4', top_margin_mm: 5, bottom_margin_mm: 24 },
      }).success,
    ).toBe(false);

    const valid = CompleteOnboardingSchema.parse({
      clinic_name: 'Test Clinic',
      city: 'Bengaluru',
      practice_type: 'solo',
      phone: '+919000012345',
      doctor: {
        full_name: 'Dr. Test Doctor',
        qualifications: ['MBBS', 'MD'],
        registration_number: 'TEST-48291',
        council: 'Test Medical Council',
      },
      letterhead: {
        mode: 'preprinted',
        paper_size: 'A5',
        top_margin_mm: 36,
        bottom_margin_mm: 28,
      },
    });
    expect(valid.data_region).toBe('ap-mumbai-1');
    expect(valid.doctor?.qualifications).toEqual(['MBBS', 'MD']);
  });
});

describe('session & role guards', () => {
  const baseCtx: AuthenticatedContext = {
    user: {
      id: '00000000-0000-4000-8000-000000000001',
      email: 'owner@example.test',
      full_name: 'Test Owner',
      is_super_admin: false,
      two_factor_enabled: false,
    },
    memberships: [
      {
        clinic_id: '00000000-0000-4000-8000-0000000000a1',
        clinic_name: 'Test Clinic',
        clinic_slug: 'test-clinic',
        city: 'Testpur',
        role: 'owner',
        doctor_profile: null,
      },
    ],
    activeClinicId: '00000000-0000-4000-8000-0000000000a1',
    activeRole: 'owner',
  };

  it('extracts cookie values safely', () => {
    expect(extractCookieValue('a=1; clinic_os_clinic_id=abc-123; b=2', 'clinic_os_clinic_id')).toBe(
      'abc-123',
    );
    expect(extractCookieValue(null, 'clinic_os_clinic_id')).toBeNull();
  });

  it('enforces role guards and mandatory super-admin 2FA', () => {
    expect(() => assertClinicRole(null, ['owner'])).toThrowError(AuthError);
    expect(assertClinicRole(baseCtx, ['owner', 'doctor']).role).toBe('owner');
    expect(() => assertClinicRole(baseCtx, ['doctor'])).toThrowError(/Insufficient role/);

    expect(() => assertSuperAdmin(baseCtx)).toThrowError(/Super admin/);
    expect(() =>
      assertSuperAdmin({
        ...baseCtx,
        user: { ...baseCtx.user, is_super_admin: true, two_factor_enabled: false },
      }),
    ).toThrowError(/Mandatory TOTP 2FA/);
    expect(
      assertSuperAdmin({
        ...baseCtx,
        user: { ...baseCtx.user, is_super_admin: true, two_factor_enabled: true },
      }).userId,
    ).toBe(baseCtx.user.id);
  });

  it('initializes Better Auth with Drizzle adapter, emailOTP, and twoFactor', async () => {
    const handle = createDb('postgres://clinic_auth:dev_only_not_secret@127.0.0.1:5432/clinic_os_dev');
    try {
      const auth = createClinicAuth({
        authDb: handle.db,
        secret: 'test-secret-minimum-32-chars-for-better-auth',
        baseURL: 'http://127.0.0.1:8787',
      });
      expect(typeof auth.handler).toBe('function');
      expect(typeof auth.api.sendVerificationOTP).toBe('function');
      expect(typeof auth.api.signInEmailOTP).toBe('function');
      expect(typeof auth.api.enableTwoFactor).toBe('function');
    } finally {
      await handle.sql.end({ timeout: 1 });
    }
  });
});
