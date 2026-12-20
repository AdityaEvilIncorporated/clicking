import type { DurableObjectNamespaceLike } from '@clinic-os/station/realtime';

/** Worker bindings (T-015, T-016, T-018). Values are Worker secrets / `.dev.vars`; names match `.env.example`. */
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
  /** Per-clinic Durable Object hub for SSE fan-out (T-016, D-022). */
  REALTIME_HUB?: DurableObjectNamespaceLike;
  /** Optional Upstash Redis REST credentials (D-031). */
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  /** Optional realtime adapter override (`durable-object` | `upstash` | `postgres` | `memory`). */
  REALTIME_PROVIDER?: string;
}
