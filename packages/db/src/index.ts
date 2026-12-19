// @clinic-os/db: Postgres 16 schema, migrations, RLS context helpers (T-005).
// Data stays in India (AGENTS.md A1): Oracle Cloud ap-mumbai-1 / ap-hyderabad-1.

export const DB_PACKAGE = '@clinic-os/db' as const;

/** Postgres major version used locally (docker-compose.dev.yml) and in production (infra/oracle-docker). */
export const POSTGRES_MAJOR = 16 as const;

/** Local dev connection string from docker-compose.dev.yml (owner role). Dev-only placeholder, not a secret. */
export const DEV_DATABASE_URL =
  'postgres://clinic_dev:dev_only_not_secret@127.0.0.1:5432/clinic_os_dev' as const;

export { DB_ROLES } from './roles';

export * from './schema';
export { createDb, withClinic, withUser } from './client';
export type { ClinicContext, Db, DbHandle, Schema, Tx, UserContext } from './client';
export {
  DOCKS_DIR,
  listDockMigrationDirs,
  listMigrations,
  migrate,
  migrateAll,
  MIGRATIONS_DIR,
  seedDocks,
} from './migrate';
export * from './drugs';
