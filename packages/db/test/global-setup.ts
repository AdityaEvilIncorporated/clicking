import postgres from 'postgres';
import {
  CONTROL_LOGIN_ROLES,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  enableDevLogins,
  isLoopbackUrl,
  PATIENT_LOGIN_ROLES,
} from '../src/dev';
import { migrateControl, migratePatient } from '../src/migrate';
import { installMirrorKey } from '../src/onboarding';
import { ADMIN_URLS, DBS, MIGRATOR, ownerUrl, type DbName } from './env';

const quiet = { max: 1, onnotice: () => undefined } as const;

/**
 * Recreates the three throwaway databases (control, shared patient, BYO patient), migrates each
 * as the NON-superuser clinic_migrator, installs the dev mirror key and enables dev logins.
 * The patient server also gets Supabase's `anon`/`authenticated` roles with the grants Supabase
 * gives them, so the hardening migration is tested for real.
 */
export default async function setup(): Promise<void> {
  for (const url of ADMIN_URLS) {
    if (!isLoopbackUrl(url))
      throw new Error('DB tests only run against a 127.0.0.1/localhost Postgres');
    const admin = postgres(url, quiet);
    try {
      await admin.unsafe(`
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${MIGRATOR}') THEN
            CREATE ROLE ${MIGRATOR} LOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE NOCREATEDB PASSWORD 'dev_only_not_secret';
          END IF;
        END $$`);
      await admin.unsafe(`ALTER ROLE ${MIGRATOR} NOSUPERUSER NOBYPASSRLS CREATEROLE`);
      // Roles left by an earlier run as another creator: give the migrator what their creator has.
      for (const r of [
        'clinic_app',
        'clinic_auth',
        'clinic_security',
        'clinic_sync',
        'clinic_outbox',
        'clinic_storage_sweeper',
      ]) {
        await admin.unsafe(`
          DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${r}') THEN
              GRANT ${r} TO ${MIGRATOR} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
            END IF;
          END $$`);
      }
    } finally {
      await admin.end();
    }
  }
  // Supabase-like API roles on the patient server, with default privileges for the migrator.
  const pAdmin = postgres(ADMIN_URLS[1] ?? '', quiet);
  try {
    await pAdmin.unsafe(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      END $$`);
  } finally {
    await pAdmin.end();
  }

  for (const db of Object.keys(DBS) as DbName[]) {
    const admin = postgres(ADMIN_URLS[DBS[db].base.includes(':5434/') ? 1 : 0] ?? '', quiet);
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${DBS[db].name} WITH (FORCE)`);
      await admin.unsafe(`CREATE DATABASE ${DBS[db].name} OWNER ${MIGRATOR}`);
      if (db === 'patient') {
        // What Supabase grants its API roles before any migration runs.
        const inDb = new URL(ADMIN_URLS[1] ?? '');
        inDb.pathname = `/${DBS[db].name}`;
        const s = postgres(inDb.toString(), quiet);
        try {
          await s.unsafe(`
            GRANT ALL ON SCHEMA public TO anon, authenticated;
            ALTER DEFAULT PRIVILEGES FOR ROLE ${MIGRATOR} IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
            ALTER DEFAULT PRIVILEGES FOR ROLE ${MIGRATOR} IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;
            ALTER DEFAULT PRIVILEGES FOR ROLE ${MIGRATOR} IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated;`);
        } finally {
          await s.end();
        }
      }
    } finally {
      await admin.end();
    }
    const owner = postgres(ownerUrl(db), quiet);
    try {
      if (db === 'control') {
        await migrateControl(owner);
        await enableDevLogins(owner, ownerUrl(db), CONTROL_LOGIN_ROLES);
      } else {
        await migratePatient(owner);
        await installMirrorKey(owner, DEV_CLINIC_DB_ENCRYPTION_KEY);
        await enableDevLogins(owner, ownerUrl(db), PATIENT_LOGIN_ROLES);
      }
    } finally {
      await owner.end();
    }
  }
}
