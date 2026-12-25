import { safeLog } from '@clinic-os/station/observability';
import type { DurableObjectNamespaceLike, RateLimitStorage } from '@clinic-os/station/realtime';

/** A Hyperdrive binding, as far as we use it (keeps this testable outside workerd, L-049). */
export interface HyperdriveLike {
  readonly connectionString: string;
}

/** Worker bindings (T-009, T-015, T-016, T-018). Values are Worker secrets / `.dev.vars`; names match `.env.example`. */
export interface Env {
  /**
   * The private database server through Hyperdrive (T-063, docs/HOSTING.md). All four are bound or
   * none. When bound they replace the plain addresses below (withDatabaseBindings).
   */
  HD_CONTROL?: HyperdriveLike;
  HD_PATIENT?: HyperdriveLike;
  HD_AUTH?: HyperdriveLike;
  HD_SWEEPER?: HyperdriveLike;
  /**
   * Control plane (users, clinics, memberships, plans, entitlements; never PHI, D-024), as the
   * clinic_app role (never the owner role). Add `?sslmode=require` for managed Postgres.
   */
  CONTROL_DATABASE_URL?: string;
  /** The shared Mumbai patient DB, clinic_app role. Clinics with their own DB override it. */
  DEFAULT_PATIENT_DATABASE_URL?: string;
  /**
   * The shared patient DB as clinic_storage_sweeper (T-020 cron, T-029 role): lists/deletes raw
   * audio in the Postgres storage fallback (never reads it) and audits wipes through
   * dk_ambient_scribe_record_sweep. Never clinic_app.
   */
  STORAGE_SWEEPER_DATABASE_URL?: string;
  /** base64 32-byte key: decrypts clinics' own patient DB URLs and signs mirror refreshes. */
  CLINIC_DB_ENCRYPTION_KEY?: string;
  /** Control plane as the clinic_auth role: Better Auth's tables only (T-009). */
  AUTH_DATABASE_URL?: string;
  /** ≥ 32 random characters (`openssl rand -base64 32`). Signs cookies, encrypts TOTP secrets. */
  BETTER_AUTH_SECRET?: string;
  /** Public origin the API is reached at (cookies are Secure when it is https). */
  BETTER_AUTH_URL?: string;
  /** The web app's origin(s), comma-separated: allowed to call /api/auth with cookies. */
  WEB_ORIGIN?: string;
  /** The public site's origin, https only: the desk QR code points patients to it (T-107). */
  PUBLIC_ORIGIN?: string;
  /** production (default) | preview | development | test. */
  APP_ENV?: string;
  /**
   * OTP transport: `none` (default; email OTP answers 503 until a Mumbai mail API is chosen) or
   * `test` (codes kept in memory for tests, readable at GET /api/auth/test-otp). `test` is
   * refused when APP_ENV is production or preview.
   */
  AUTH_OTP_PROVIDER?: string;
  /** Optional Brevo email OTP bootstrap credentials (used when no DB email config is active). */
  BREVO_API_KEY?: string;
  BREVO_FROM_EMAIL?: string;
  BREVO_FROM_NAME?: string;
  /** GCS asia-south1 storage for doctor signatures & Rx PDFs (T-015, T-026). */
  GCP_SA_KEY_JSON?: string;
  GCS_BUCKET?: string;
  /** Per-clinic Durable Object hub for SSE fan-out (T-016, D-022). */
  REALTIME_HUB?: DurableObjectNamespaceLike;
  /** Optional Upstash Redis REST credentials (D-031). */
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  /**
   * Set by node.ts only: the one process on our own server counts sign-in tries itself (T-139). An
   * object, so no Worker setting or secret, which are texts, can claim it.
   */
  SIGN_IN_LIMITS?: RateLimitStorage;
  /** Optional realtime adapter override (`durable-object` | `upstash` | `postgres` | `memory`). */
  REALTIME_PROVIDER?: string;
  /** AI residency mode (`mock` | `dev_synthetic` | `vertex_mumbai`) and optional env overrides. */
  AI_MODE?: string;
  VERTEX_MODEL_ID?: string;
  GEMINI_DEV_SYNTHETIC_API_KEY?: string;
  GCP_PROJECT_ID?: string;
  GCP_LOCATION?: string;
  AZURE_OPENAI_ENDPOINT?: string;
  AZURE_OPENAI_REGION?: string;
  AZURE_OPENAI_KEY?: string;
  AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT?: string;
  AZURE_OPENAI_API_VERSION?: string;
  AWS_REGION?: string;
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  AWS_SESSION_TOKEN?: string;
  BEDROCK_MODEL_ID?: string;
  /** Paid Google for one or two consenting clinics (T-095). Names of their own: see .env.example. */
  GOOGLE_SCRIBE_PROJECT_ID?: string;
  GOOGLE_SCRIBE_SA_KEY_JSON?: string;
  GOOGLE_SCRIBE_MODEL_ID?: string;
  /** Optional WhatsApp Cloud API credentials (defaults to wa.me deep links). */
  WA_PHONE_NUMBER_ID?: string;
  WA_ACCESS_TOKEN?: string;
}

/**
 * Each Hyperdrive binding and the plain address it replaces. The migration owner role never gets
 * one: the Worker must not be able to change tables or skip row security.
 */
export const DATABASE_BINDINGS = {
  HD_CONTROL: 'CONTROL_DATABASE_URL',
  HD_PATIENT: 'DEFAULT_PATIENT_DATABASE_URL',
  HD_AUTH: 'AUTH_DATABASE_URL',
  HD_SWEEPER: 'STORAGE_SWEEPER_DATABASE_URL',
} as const satisfies Partial<Record<keyof Env, keyof Env>>;

/** Names the binding that is wrong, never its value. */
export class DatabaseBindingError extends Error {
  override readonly name = 'DatabaseBindingError';
  constructor(readonly binding: string) {
    super(`database binding ${binding} is missing or empty`);
  }
}

/**
 * Points the four database addresses at Hyperdrive when it is bound. Without any binding (tests,
 * local work, a deploy on plain addresses) `env` is returned as it is. With only some of them it
 * throws, because the Worker would otherwise mix two sets of databases.
 */
export function withHyperdrive<E extends Env>(env: E): E {
  const names = Object.keys(DATABASE_BINDINGS) as (keyof typeof DATABASE_BINDINGS)[];
  if (names.every((name) => env[name] === undefined)) return env;
  const urls: Partial<Env> = {};
  for (const name of names) {
    const url = env[name]?.connectionString;
    if (!url) throw new DatabaseBindingError(name);
    urls[DATABASE_BINDINGS[name]] = url;
  }
  return { ...env, ...urls };
}

interface WorkerHandlers<C> {
  fetch(request: Request, env: Env, ctx: C): Response | Promise<Response>;
  scheduled(controller: unknown, env: Env, ctx: C): void;
}

/** Applies withHyperdrive to requests and scheduled jobs alike. */
export function withDatabaseBindings<C>(worker: WorkerHandlers<C>): WorkerHandlers<C> {
  return {
    fetch(request, env, ctx) {
      let mapped: Env;
      try {
        mapped = withHyperdrive(env);
      } catch (err) {
        if (!(err instanceof DatabaseBindingError)) throw err;
        safeLog('error', { code: 'DATABASE_UNAVAILABLE' });
        // Every request fails, /health included, so the deploy's check stops here.
        return Response.json(
          { ok: false, code: 'DATABASE_UNAVAILABLE', error: err.message },
          { status: 500 },
        );
      }
      return worker.fetch(request, mapped, ctx);
    },
    scheduled(controller, env, ctx) {
      // A throw marks the cron run as failed. The message holds a binding name only.
      worker.scheduled(controller, withHyperdrive(env), ctx);
    },
  };
}

/** The three sites' addresses, in this order: clinic, admin, public. */
export function siteOrigins(env: Env): (string | undefined)[] {
  const [web, admin] = (env.WEB_ORIGIN ?? '').split(',').map((o) => o.trim());
  return [web, admin, env.PUBLIC_ORIGIN?.trim()].map((o) => o || undefined);
}

/** A real address: https, only a name, and not one of the test site's or this computer's. */
function isLiveOrigin(value: string | undefined): boolean {
  if (!value || !URL.canParse(value)) return false;
  const { origin, protocol, hostname } = new URL(value);
  return (
    origin === value &&
    protocol === 'https:' &&
    hostname.includes('.') &&
    !/(^|\.)(pages\.dev|workers\.dev|localhost|test|example|invalid)$|^[\d.]+$/.test(hostname)
  );
}

/**
 * What stops the API on our own server from starting (T-139), or null. In production it names the
 * setting, never its value: the test sign-in code, made-up AI and Google's free key have no place
 * beside real patients (D-027). An unknown or missing APP_ENV counts as production.
 */
export function startProblem(env: Env): string | null {
  if (['preview', 'development', 'test'].includes(env.APP_ENV ?? '')) return null;
  if (env.APP_ENV !== 'production') return 'APP_ENV is not production';
  if (env.AUTH_OTP_PROVIDER?.trim() === 'test') return 'AUTH_OTP_PROVIDER shows sign-in codes';
  if (env.AI_MODE?.trim() !== 'vertex_mumbai') return 'AI_MODE is not vertex_mumbai';
  if (env.GEMINI_DEV_SYNTHETIC_API_KEY?.trim()) return 'GEMINI_DEV_SYNTHETIC_API_KEY is set';
  const sites = siteOrigins(env);
  if (!sites.slice(0, 2).every(isLiveOrigin)) return 'WEB_ORIGIN is not the two live sites';
  if (!isLiveOrigin(sites[2])) return 'PUBLIC_ORIGIN is not the live public site';
  if (env.BETTER_AUTH_URL?.trim() !== sites[0]) return 'BETTER_AUTH_URL is not the clinic site';
  return null;
}
