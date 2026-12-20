// Better Auth for Clinic OS (T-009, ported from AGY's PR 16 to Workers + the control plane).
//
//   - Database: the CONTROL PLANE (D-024), as the clinic_auth role (AUTH_DATABASE_URL), through
//     Drizzle. Tables: users, sessions, accounts, verifications, two_factors (control 0002/0006).
//   - Sign-in: email OTP only (no passwords). WhatsApp OTP waits for Meta WABA (provider stub).
//   - Admin TOTP 2FA (twoFactor plugin). Better Auth only challenges password/phone sign-ins, so
//     `otpSignInTwoFactor` below adds the same challenge to email-OTP sign-in: an account with
//     TOTP on never gets a session from an email code alone. Super admins must have it on
//     (assertSuperAdmin).
//   - Worker-safe: `better-auth/minimal` (no Kysely), Web Crypto, one instance per request
//     (Workers can't share the DB socket between requests). Telemetry off (no egress).
import { betterAuth } from 'better-auth/minimal';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import type { BetterAuthPlugin } from 'better-auth/types';
import { deleteSessionCookie } from 'better-auth/cookies';
import { generateRandomString } from 'better-auth/crypto';
import { emailOTP, twoFactor } from 'better-auth/plugins';
import type { Db } from '@clinic-os/db/client';
import { accounts, authUsers, sessions, twoFactors, verifications } from '@clinic-os/db/schema';
import type { RateLimitStorage } from '../realtime/rate-limit';
import { UnconfiguredEmailOtpProvider, type EmailOtpProvider } from './providers';
import { isTotpFresh } from './session';

export interface CreateClinicAuthOptions {
  /** Drizzle handle on the control plane as `clinic_auth` (AUTH_DATABASE_URL). */
  authDb: Db;
  /** BETTER_AUTH_SECRET (≥ 32 random bytes; Worker secret). */
  secret: string;
  /** BETTER_AUTH_URL, the public origin the API is served from (e.g. https://app.example). */
  baseURL: string;
  /** Origins allowed to call the auth endpoints with cookies (WEB_ORIGIN). */
  trustedOrigins?: string[];
  emailOtpProvider?: EmailOtpProvider;
  /** Distributed rate-limit storage (Upstash Redis in prod/preview, memory fallback in tests). */
  rateLimitStorage?: RateLimitStorage;
  /** Tests only: disable Better Auth rate limiting when running rapid test sign-ins. */
  disableRateLimit?: boolean;
}

/** Drizzle tables keyed by the model names configured below (the adapter's schema check). */
export const authSchema = {
  users: authUsers,
  sessions,
  accounts,
  verifications,
  two_factors: twoFactors,
} as const;

const TWO_FACTOR_COOKIE = 'two_factor'; // better-auth/plugins/two-factor TWO_FACTOR_COOKIE_NAME
const TWO_FACTOR_CHALLENGE_SECONDS = 600;

/**
 * Applies Better Auth's 2FA challenge to `/sign-in/email-otp` (the plugin only covers
 * `/sign-in/email`, `/sign-in/username`, `/sign-in/phone-number`). Mirrors the plugin's own
 * after-hook: drop the session the OTP sign-in just created, store a short-lived challenge and
 * set the signed `two_factor` cookie, so `/two-factor/verify-totp` (or a backup code) finishes
 * the sign-in. Tested in auth.db.test.ts against the real plugin.
 */
export function otpSignInTwoFactor(): BetterAuthPlugin {
  return {
    id: 'clinic-os-otp-two-factor',
    hooks: {
      before: [
        {
          matcher: (ctx: { path?: string }) => ctx.path === '/two-factor/disable',
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getSessionFromCtx(ctx);
            if (!session) return;
            const totpVerifiedAt = (
              session.session as { totpVerifiedAt?: Date | string | null }
            ).totpVerifiedAt;
            if (!isTotpFresh(totpVerifiedAt)) {
              throw APIError.from('FORBIDDEN', {
                code: 'TWO_FACTOR_REQUIRED',
                message: 'Verify your authenticator-app code again before disabling 2FA',
              });
            }
          }),
        },
      ],
      after: [
        {
          matcher: (ctx: { path?: string }) => ctx.path === '/two-factor/verify-totp',
          handler: createAuthMiddleware(async (ctx) => {
            if (ctx.context.returned instanceof Error) return;
            const active =
              ctx.context.newSession?.session?.token ??
              ctx.context.session?.session?.token ??
              (await getSessionFromCtx(ctx))?.session?.token;
            if (!active) return;
            await ctx.context.internalAdapter.updateSession(active, {
              totpVerifiedAt: new Date(),
            } as Record<string, unknown>);
          }),
        },
        {
          matcher: (ctx: { path?: string }) => ctx.path === '/sign-in/email-otp',
          handler: createAuthMiddleware(async (ctx) => {
            const data = ctx.context.newSession;
            if (!data) return;
            const user = data.user as typeof data.user & { twoFactorEnabled?: boolean | null };
            if (!user.twoFactorEnabled) return;
            deleteSessionCookie(ctx, true);
            await ctx.context.internalAdapter.deleteSession(data.session.token);
            ctx.context.setNewSession(null);
            const identifier = `2fa-${generateRandomString(20)}`;
            const expiresAt = new Date(Date.now() + TWO_FACTOR_CHALLENGE_SECONDS * 1000);
            await ctx.context.internalAdapter.createVerificationValue({
              value: user.id,
              identifier,
              expiresAt,
            });
            await ctx.context.internalAdapter.createVerificationValue({
              value: '0',
              identifier: `2fa-attempts-${identifier}`,
              expiresAt,
            });
            const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE, {
              maxAge: TWO_FACTOR_CHALLENGE_SECONDS,
            });
            await ctx.setSignedCookie(
              cookie.name,
              identifier,
              ctx.context.secret,
              cookie.attributes,
            );
            return ctx.json({ twoFactorRedirect: true, twoFactorMethods: ['totp'] });
          }),
        },
      ],
    },
  };
}

/** First line only, no SQL params, no emails, no digit runs (OTP codes, phone numbers). */
export function redactAuthLog(message: unknown): string {
  const first = String(message).split('\n')[0] ?? '';
  return first
    .replace(/params:.*$/i, 'params: [redacted]')
    .replace(/values \(.*$/i, 'values [redacted]')
    .replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, '[email]')
    .replace(/\d{4,}/g, '[n]')
    .slice(0, 200);
}

export function createClinicAuth(options: CreateClinicAuthOptions) {
  const emailProvider = options.emailOtpProvider ?? new UnconfiguredEmailOtpProvider();
  const secure = options.baseURL.startsWith('https://');

  return betterAuth({
    appName: 'Clinic OS',
    secret: options.secret,
    baseURL: options.baseURL,
    basePath: '/api/auth',
    ...(options.trustedOrigins ? { trustedOrigins: options.trustedOrigins } : {}),
    telemetry: { enabled: false },
    // Better Auth's default logger prints failed SQL with its params (emails). Log the level and
    // a redacted first line only (A1.3).
    logger: {
      level: 'error',
      log: (level, message) => {
        console.error(`[auth] ${level}: ${redactAuthLog(message)}`);
      },
    },
    database: drizzleAdapter(options.authDb, {
      provider: 'pg',
      schema: authSchema,
    }),
    advanced: {
      database: { generateId: 'uuid' },
      useSecureCookies: secure,
      // Cloudflare sets cf-connecting-ip; used for rate limiting and the session row.
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip', 'x-forwarded-for'] },
    },
    rateLimit: options.disableRateLimit
      ? { enabled: false }
      : {
          enabled: true,
          ...(options.rateLimitStorage ? { customStorage: options.rateLimitStorage } : {}),
        },
    emailAndPassword: { enabled: false },
    user: {
      modelName: 'users',
      fields: {
        name: 'full_name',
        emailVerified: 'email_verified',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    session: {
      modelName: 'sessions',
      fields: {
        userId: 'user_id',
        expiresAt: 'expires_at',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
      additionalFields: {
        totpVerifiedAt: {
          type: 'date',
          fieldName: 'totp_verified_at',
          required: false,
          input: false,
        },
      },
    },
    account: {
      modelName: 'accounts',
      fields: {
        userId: 'user_id',
        accountId: 'account_id',
        providerId: 'provider_id',
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        idToken: 'id_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    verification: {
      modelName: 'verifications',
      fields: {
        expiresAt: 'expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    databaseHooks: {
      user: {
        create: {
          // users.full_name is NOT NULL and non-blank; OTP sign-up has no name yet (onboarding
          // sets the doctor's name). users.email must be lower case (CHECK).
          before: async (user) => {
            const name = typeof user.name === 'string' ? user.name.trim() : '';
            return {
              data: {
                ...user,
                email: user.email.trim().toLowerCase(),
                name: name.length > 0 ? name : 'New user',
              },
            };
          },
        },
      },
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 300,
        allowedAttempts: 5,
        storeOTP: 'hashed',
        async sendVerificationOTP({ email, otp, type }) {
          await emailProvider.sendOtp({ email: email.trim().toLowerCase(), otp, type });
        },
      }),
      twoFactor({
        issuer: 'Clinic OS',
        allowPasswordless: true,
        twoFactorTable: 'two_factors',
        schema: {
          user: { fields: { twoFactorEnabled: 'two_factor_enabled' } },
          twoFactor: {
            modelName: 'two_factors',
            fields: {
              userId: 'user_id',
              backupCodes: 'backup_codes',
              failedVerificationCount: 'failed_verification_count',
              lockedUntil: 'locked_until',
            },
          },
        },
      }),
      otpSignInTwoFactor(),
    ],
  });
}

export type ClinicAuth = ReturnType<typeof createClinicAuth>;
