// @clinic-os/db: Postgres 16 schema, migrations, RLS context helpers (T-005), split into a control
// plane and per-clinic patient DBs (T-018, D-024). Data stays in India (AGENTS.md A1, D-019):
// managed Postgres in Mumbai via connection URLs only.

export const DB_PACKAGE = '@clinic-os/db' as const;

/** Postgres major version used locally (docker-compose.dev.yml) and in production (D-018). */
export const POSTGRES_MAJOR = 16 as const;

/** Local control-plane DB from docker-compose.dev.yml (owner role). Dev-only placeholder, not a secret. */
export const DEV_CONTROL_DATABASE_URL =
  'postgres://clinic_dev:dev_only_not_secret@127.0.0.1:5432/clinic_os_dev' as const;
/** Local shared patient DB from docker-compose.dev.yml (owner role). Dev-only placeholder. */
export const DEV_PATIENT_DATABASE_URL =
  'postgres://clinic_dev:dev_only_not_secret@127.0.0.1:5434/clinic_os_patients' as const;
/** @deprecated since T-018: the control-plane dev URL. Use DEV_CONTROL_DATABASE_URL. */
export const DEV_DATABASE_URL = DEV_CONTROL_DATABASE_URL;

export { DB_ROLES } from './roles';

export * from './schema';
export { createDb, withClinic, withUser } from './client';
export type { ClinicContext, Db, DbHandle, Schema, Tx, UserContext } from './client';
export {
  ClinicDbCryptoError,
  decryptIntegrationSecrets,
  decryptPatientDbUrl,
  deriveIntegrationsKey,
  encryptIntegrationSecrets,
  encryptPatientDbUrl,
  importClinicDbKeys,
  maskSecretValue,
  type ClinicDbKeys,
  type IntegrationCryptoKey,
} from './crypto';
export {
  applyMirrorSnapshot,
  mirrorIsStale,
  readMirrorVersion,
  syncPendingClinics,
  takeMirrorSnapshot,
  type MirrorSnapshot,
  type SyncResult,
} from './mirror';
export {
  ClinicDbError,
  createClinicDbRouter,
  type ClinicDbErrorCode,
  type ClinicDbRouter,
  type ClinicDbRouterOptions,
} from './router';
export {
  installMirrorKey,
  onboardByoPatientDb,
  OnboardingError,
  REQUIRED_PATIENT_EXTENSIONS,
  type ByoPatientDbInput,
  type ByoPatientDbResult,
} from './onboarding';
export {
  CONTROL_MIGRATIONS_DIR,
  DOCKS_DIR,
  listDockMigrationDirs,
  listMigrations,
  migrate,
  migrateControl,
  migratePatient,
  PATIENT_MIGRATIONS_DIR,
  seedDocks,
} from './migrate';
export * from './drugs';
