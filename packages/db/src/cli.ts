// pnpm --filter @clinic-os/db run <migrate|seed|dev-roles> [control|patient]
// Owner (migration) URLs, defaulting to the local docker compose databases (D-024):
//   CONTROL_OWNER_DATABASE_URL   control plane
//   PATIENT_OWNER_DATABASE_URL   the shared patient DB (BYO DBs: onboardByoPatientDb)
// CLINIC_DB_ENCRYPTION_KEY: `migrate` installs the derived mirror-verification key in the patient
// DB (required for a non-loopback patient DB; locally the dev placeholder key is used).
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import {
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  enableDevLogins,
  CONTROL_LOGIN_ROLES,
  isLoopbackUrl,
  PATIENT_LOGIN_ROLES,
} from './dev';
import { DEV_CONTROL_DATABASE_URL, DEV_PATIENT_DATABASE_URL } from './index';
import { migrateControl, migratePatient, seedDocks } from './migrate';
import { applyMirrorSnapshot, takeMirrorSnapshot } from './mirror';
import { installMirrorKey } from './onboarding';
import { importClinicDbKeys } from './crypto';
import { SEED_IDS, seedControl, seedPatient } from './seed';
import * as schema from './schema';

const [command, target = 'all'] = process.argv.slice(2);
const controlUrl = process.env.CONTROL_OWNER_DATABASE_URL || DEV_CONTROL_DATABASE_URL;
const patientUrl = process.env.PATIENT_OWNER_DATABASE_URL || DEV_PATIENT_DATABASE_URL;
const open = (url: string) => postgres(url, { max: 1, onnotice: () => undefined });

function encryptionKey(): string {
  const k = process.env.CLINIC_DB_ENCRYPTION_KEY;
  if (k) return k;
  if (isLoopbackUrl(patientUrl)) return DEV_CLINIC_DB_ENCRYPTION_KEY;
  throw new Error('CLINIC_DB_ENCRYPTION_KEY is required for a non-local patient DB');
}

const control = target === 'patient' ? null : open(controlUrl);
const patient = target === 'control' ? null : open(patientUrl);

try {
  if (!['all', 'control', 'patient'].includes(target))
    throw new Error('target: all | control | patient');
  if (command === 'migrate') {
    if (control) {
      const applied = await migrateControl(control);
      process.stdout.write(
        `control migrations applied: ${applied.length ? applied.join(', ') : 'none'}\n`,
      );
    }
    if (patient) {
      const applied = await migratePatient(patient);
      await installMirrorKey(patient, encryptionKey());
      process.stdout.write(
        `patient migrations applied: ${applied.length ? applied.join(', ') : 'none'}\n`,
      );
    }
  } else if (command === 'seed') {
    if (!control || !patient) throw new Error('seed needs both databases (target all)');
    await seedControl(control);
    // Register the seed clinics in the patient DB through the real signed refresh.
    const keys = await importClinicDbKeys(encryptionKey());
    // Own connections for Drizzle: drizzle-orm's postgres-js driver replaces the client's
    // json/jsonb serializers, which breaks raw queries on a shared client (LESSONS).
    const ormControl = open(controlUrl);
    const ormPatient = open(patientUrl);
    try {
      const controlDb = drizzle(ormControl, { schema });
      const patientDb = drizzle(ormPatient, { schema });
      for (const clinicId of [SEED_IDS.clinicA, SEED_IDS.clinicB]) {
        const snapshot = await takeMirrorSnapshot(controlDb, clinicId);
        if (snapshot) await applyMirrorSnapshot(patientDb, keys, snapshot);
      }
    } finally {
      await Promise.all([ormControl.end(), ormPatient.end()]);
    }
    await seedPatient(patient);
    await seedDocks(patient);
    process.stdout.write('synthetic seed done\n');
  } else if (command === 'dev-roles') {
    if (control) await enableDevLogins(control, controlUrl, CONTROL_LOGIN_ROLES);
    if (patient) await enableDevLogins(patient, patientUrl, PATIENT_LOGIN_ROLES);
    process.stdout.write('app roles can log in locally (dev placeholder password)\n');
  } else {
    process.stderr.write('usage: cli.ts migrate | seed | dev-roles [all | control | patient]\n');
    process.exitCode = 2;
  }
} catch (err) {
  // Error messages only: never row data or URLs (AGENTS A1.3).
  process.stderr.write(`${(err as Error).message}\n`);
  process.exitCode = 1;
} finally {
  await Promise.all([control?.end(), patient?.end()]);
}
