/** Worker bindings (T-015). Values are Worker secrets / `.dev.vars`; names match `.env.example`. */
export interface Env {
  /** clinic_app role URL (never the owner role). Add `?sslmode=require` for managed Postgres. */
  DATABASE_URL?: string;
}
