import type { DurableObjectNamespaceLike } from '@clinic-os/station/realtime';

/** Worker bindings (T-009, T-015, T-016, T-018). Values are Worker secrets / `.dev.vars`; names match `.env.example`. */
export interface Env {
  /**
   * Control plane (users, clinics, memberships, plans, entitlements; never PHI, D-024), as the
   * clinic_app role (never the owner role). Add `?sslmode=require` for managed Postgres.
   */
  CONTROL_DATABASE_URL?: string;
  /** The shared Mumbai patient DB, clinic_app role. Clinics with their own DB override it. */
  DEFAULT_PATIENT_DATABASE_URL?: string;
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
  /** production (default) | preview | development | test. */
  APP_ENV?: string;
  /**
   * OTP transport: `none` (default; email OTP answers 503 until a Mumbai mail API is chosen) or
   * `test` (codes kept in memory for tests, readable at GET /api/auth/test-otp). `test` is
   * refused when APP_ENV is production or preview.
   */
  AUTH_OTP_PROVIDER?: string;
  /** GCS asia-south1 storage for doctor signatures & Rx PDFs (T-015, T-026). */
  GCP_SA_KEY_JSON?: string;
  GCS_BUCKET?: string;
  /** Per-clinic Durable Object hub for SSE fan-out (T-016, D-022). */
  REALTIME_HUB?: DurableObjectNamespaceLike;
  /** Optional Upstash Redis REST credentials (D-031). */
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  /** Optional realtime adapter override (`durable-object` | `upstash` | `postgres` | `memory`). */
  REALTIME_PROVIDER?: string;
}
