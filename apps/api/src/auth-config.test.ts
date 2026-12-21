import { describe, expect, it } from 'vitest';
import { AuthConfigError, readAuthConfig } from './auth-config';

const SECRET = 'x'.repeat(40);

describe('readAuthConfig', () => {
  it('is off without an auth DB or secret', () => {
    expect(readAuthConfig({})).toBeNull();
    expect(readAuthConfig(undefined)).toBeNull();
  });
  it('defaults to production and no OTP transport', () => {
    const c = readAuthConfig({ BETTER_AUTH_SECRET: SECRET });
    expect(c).toMatchObject({ appEnv: 'production', otpProvider: 'none', trustedOrigins: [] });
  });
  it('refuses a missing or short secret, and the test OTP inbox in production/preview', () => {
    expect(() => readAuthConfig({ AUTH_DATABASE_URL: 'postgres://x' })).toThrow(AuthConfigError);
    expect(() => readAuthConfig({ BETTER_AUTH_SECRET: 'short' })).toThrow(/weak_secret/);
    for (const APP_ENV of ['production', 'preview', 'nonsense']) {
      expect(() =>
        readAuthConfig({ BETTER_AUTH_SECRET: SECRET, APP_ENV, AUTH_OTP_PROVIDER: 'test' }),
      ).toThrow(/test_otp_in_production/);
    }
  });
  it('allows the test inbox and localhost origins only in development/test', () => {
    const c = readAuthConfig({
      BETTER_AUTH_SECRET: SECRET,
      APP_ENV: 'test',
      AUTH_OTP_PROVIDER: 'test',
      WEB_ORIGIN: 'https://app.example.test, javascript:alert(1)',
    });
    expect(c?.otpProvider).toBe('test');
    expect(c?.trustedOrigins).toEqual([
      'https://app.example.test',
      'http://localhost:5173',
      'http://127.0.0.1:5173',
    ]);
  });
});
