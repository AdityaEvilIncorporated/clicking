// Extra rules on Better Auth's own endpoints (T-083). Hooks match the endpoint's route, not the
// raw URL, so a differently written path (trailing or double slash) can't slip past them.
import type { BetterAuthPlugin } from 'better-auth/types';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import type { RateLimitRule, RateLimitStorage } from '../realtime/rate-limit';
import { isTotpFresh } from './session';

/** Per email, across all addresses. Better Auth's own per-address limits apply as well. */
export const EMAIL_CODE_SEND_LIMIT: RateLimitRule = { window: 15 * 60, max: 5 };
export const EMAIL_CODE_GUESS_LIMIT: RateLimitRule = { window: 15 * 60, max: 10 };
/**
 * Authenticator and backup-code checks per account from a signed-in session. Better Auth locks
 * the account after failed checks only while signing in, not for a session that already exists.
 */
export const SESSION_TOTP_LIMIT: RateLimitRule = { window: 15 * 60, max: 10 };

const SEND_CODE = '/email-otp/send-verification-otp';
const SIGN_IN = '/sign-in/email-otp';
const TOTP_URI = '/two-factor/get-totp-uri';

/**
 * Endpoints the plugins expose that Soma does not use: there are no passwords, no email change
 * and no emailed second factor. Some only do work when the account exists, which would show
 * whether it does, so they answer 404 for everyone.
 */
const UNUSED_PATHS: ReadonlySet<string> = new Set([
  '/two-factor/send-otp',
  '/two-factor/verify-otp',
  '/email-otp/check-verification-otp',
  '/email-otp/verify-email',
  '/email-otp/request-password-reset',
  '/email-otp/reset-password',
  '/email-otp/request-email-change',
  '/email-otp/change-email',
  '/forget-password/email-otp',
]);

const FRESH_TOTP_PATHS: ReadonlySet<string> = new Set([
  '/two-factor/disable',
  '/two-factor/generate-backup-codes',
]);

const SESSION_TOTP_PATHS: ReadonlySet<string> = new Set([
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
]);

type HookContext = { path?: string };
const pathIn = (paths: ReadonlySet<string>) => (ctx: HookContext) => paths.has(ctx.path ?? '');
const pathIs = (path: string) => (ctx: HookContext) => ctx.path === path;

/** Keyed hash, so the rate-limit store never holds an email address (A1.3). */
async function emailKey(secret: string, email: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(email.trim().toLowerCase()));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Refuses endpoints Soma does not use, and sensitive ones without a fresh authenticator check. */
export function twoFactorGuards(): BetterAuthPlugin {
  return {
    id: 'clinic-os-two-factor-guards',
    hooks: {
      before: [
        {
          matcher: pathIn(UNUSED_PATHS),
          handler: createAuthMiddleware(async () => {
            throw APIError.from('NOT_FOUND', { code: 'NOT_FOUND', message: 'Not found' });
          }),
        },
        {
          matcher: pathIs(SEND_CODE),
          handler: createAuthMiddleware(async (ctx) => {
            // The other code types send only when the account exists.
            if ((ctx.body as { type?: unknown } | undefined)?.type !== 'sign-in') {
              throw APIError.from('BAD_REQUEST', {
                code: 'INVALID_OTP_TYPE',
                message: 'Only sign-in codes can be sent',
              });
            }
          }),
        },
        {
          matcher: pathIn(FRESH_TOTP_PATHS),
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getSessionFromCtx(ctx);
            if (!session) return; // the endpoint itself answers 401
            const { totpVerifiedAt } = session.session as {
              totpVerifiedAt?: Date | string | null;
            };
            if (!isTotpFresh(totpVerifiedAt)) {
              throw APIError.from('FORBIDDEN', {
                code: 'TWO_FACTOR_REQUIRED',
                message: 'Verify your authenticator-app code again to continue',
              });
            }
          }),
        },
        {
          // The URI holds the authenticator secret. After setup nobody needs it again, not even
          // a session with a fresh check.
          matcher: pathIs(TOTP_URI),
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getSessionFromCtx(ctx);
            if (!session) return;
            const user = session.user as { id: string; twoFactorEnabled?: boolean | null };
            const row = await ctx.context.adapter.findOne<{ verified?: boolean | null }>({
              model: 'twoFactor',
              where: [{ field: 'userId', value: user.id }],
            });
            if (user.twoFactorEnabled || (row && row.verified !== false)) {
              throw APIError.from('FORBIDDEN', {
                code: 'TOTP_ALREADY_SET_UP',
                message: 'Authenticator setup is already complete',
              });
            }
          }),
        },
      ],
    },
  };
}

/** Limits that follow the email or account instead of the network address. */
export function accountRateLimits(storage: RateLimitStorage): BetterAuthPlugin {
  const consume = async (key: string, rule: RateLimitRule): Promise<void> => {
    const { allowed, retryAfter } = await storage.consume(key, rule);
    if (allowed) return;
    // Same wording as Better Auth's per-address limit, and decided before any account lookup.
    throw new APIError(
      'TOO_MANY_REQUESTS',
      { message: 'Too many requests. Please try again later.' },
      { 'X-Retry-After': String(retryAfter ?? rule.window) },
    );
  };
  const perEmail = (name: string, rule: RateLimitRule) =>
    createAuthMiddleware(async (ctx) => {
      const email = (ctx.body as { email?: unknown } | undefined)?.email;
      if (typeof email !== 'string') return; // the endpoint refuses the body
      await consume(`${name}:${await emailKey(ctx.context.secret, email)}`, rule);
    });

  return {
    id: 'clinic-os-account-rate-limits',
    hooks: {
      before: [
        { matcher: pathIs(SEND_CODE), handler: perEmail('otp-send', EMAIL_CODE_SEND_LIMIT) },
        { matcher: pathIs(SIGN_IN), handler: perEmail('otp-guess', EMAIL_CODE_GUESS_LIMIT) },
        {
          matcher: pathIn(SESSION_TOTP_PATHS),
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getSessionFromCtx(ctx);
            if (session) await consume(`totp-session:${session.user.id}`, SESSION_TOTP_LIMIT);
          }),
        },
      ],
    },
  };
}
