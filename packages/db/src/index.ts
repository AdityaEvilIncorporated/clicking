// Placeholder for @clinic-os/db. T-005 adds the Drizzle schema, migrations, RLS and has_dock().
// Data stays in India (AGENTS.md A1): Oracle Cloud ap-mumbai-1 / ap-hyderabad-1.

export const DB_PACKAGE = '@clinic-os/db' as const;

/** Postgres major version used locally (docker-compose.dev.yml) and in production (infra/oracle-docker). */
export const POSTGRES_MAJOR = 16 as const;

/** Local dev connection string from docker-compose.dev.yml. Dev-only placeholder, not a secret. */
export const DEV_DATABASE_URL =
  'postgres://clinic_dev:dev_only_not_secret@127.0.0.1:5432/clinic_os_dev' as const;
