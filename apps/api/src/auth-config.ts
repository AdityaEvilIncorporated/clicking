import type { Env } from './env';

export type AppEnv = 'production' | 'preview' | 'development' | 'test';

export interface AuthConfig {
  appEnv: AppEnv;
  secret: string;
  baseURL: string;
  trustedOrigins: string[];
  otpProvider: 'none' | 'test';
  /**
   * False in production without a shared rate-limit store: per-isolate counters would let an
   * attacker spread guesses over isolates, so auth-routes.ts refuses to serve sign-in. On our own
   * server the one process is the shared store (SIGN_IN_LIMITS).
   */
  rateLimitReady: boolean;
}

/** Thrown for a bad auth configuration. Fixed codes, never the values. */
export class AuthConfigError extends Error {
  override readonly name = 'AuthConfigError';
  constructor(
    readonly code: 'missing_secret' | 'weak_secret' | 'test_otp_in_production' | 'bad_url',
  ) {
    super(`auth configuration error: ${code}`);
  }
}

const APP_ENVS: readonly AppEnv[] = ['production', 'preview', 'development', 'test'];

/** Reads and checks the auth bindings. null = auth not configured (no secret and no auth DB). */
export function readAuthConfig(env: Env | undefined): AuthConfig | null {
  if (!env?.AUTH_DATABASE_URL && !env?.BETTER_AUTH_SECRET) return null;
  const appEnv: AppEnv = APP_ENVS.includes(env.APP_ENV as AppEnv)
    ? (env.APP_ENV as AppEnv)
    : 'production';
  const secret = env.BETTER_AUTH_SECRET?.trim() ?? '';
  if (!secret) throw new AuthConfigError('missing_secret');
  if (secret.length < 32) throw new AuthConfigError('weak_secret');
  const otpProvider = env.AUTH_OTP_PROVIDER?.trim() === 'test' ? 'test' : 'none';
  if (otpProvider === 'test' && (appEnv === 'production' || appEnv === 'preview')) {
    throw new AuthConfigError('test_otp_in_production');
  }
  const baseURL = env.BETTER_AUTH_URL?.trim() || 'http://127.0.0.1:8787';
  if (!/^https?:\/\/[^\s/]+/.test(baseURL)) throw new AuthConfigError('bad_url');
  const trustedOrigins = (env.WEB_ORIGIN ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => /^https?:\/\/[^\s/]+$/.test(o));
  if (appEnv === 'development' || appEnv === 'test') {
    trustedOrigins.push('http://localhost:5173', 'http://127.0.0.1:5173');
  }
  const hasSharedStore =
    typeof env.SIGN_IN_LIMITS?.consume === 'function' ||
    Boolean(env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN);
  return {
    appEnv,
    secret,
    baseURL,
    trustedOrigins: [...new Set(trustedOrigins)],
    otpProvider,
    rateLimitReady: appEnv !== 'production' || hasSharedStore,
  };
}
