// Bring-your-own patient DB onboarding (D-024, T-018). Node only (runs migrations from disk).
//
// A clinic may keep its patient data in its own Mumbai Postgres. Before the control plane
// points the clinic at it, this check:
//   1. connects with the owner/admin URL the clinic gave (used once, never stored or logged);
//   2. requires Postgres 16+ and the extensions pg_trgm, fuzzystrmatch and pgcrypto;
//   3. runs the patient migrations (+ dock migrations) and installs the mirror-verification key;
//   4. gives clinic_app a fresh random password (unless an app URL is supplied) and checks that
//      role is NOSUPERUSER/NOBYPASSRLS;
//   5. records the owner's region note (must say Mumbai) and stores the clinic_app URL,
//      AES-256-GCM encrypted, through app.set_clinic_patient_db() as a super admin.
// The clinic's mirrors are filled by the first request (router freshness check) or the sync
// worker, both of which see the version bump from step 5. Moving existing patient rows from
// the shared DB is a separate, manual migration (not done here).
import { randomBytes } from 'node:crypto';
import { sql as dsql } from 'drizzle-orm';
import postgres from 'postgres';
import { withUser, type Db } from './client';
import { encryptPatientDbUrl, importClinicDbKeys, type ClinicDbKeys } from './crypto';
import { DOCKS_DIR, migratePatient } from './migrate';
import { DB_ROLES } from './roles';

export const REQUIRED_PATIENT_EXTENSIONS = ['pg_trgm', 'fuzzystrmatch', 'pgcrypto'] as const;
export const MIN_POSTGRES_VERSION_NUM = 160000;

export class OnboardingError extends Error {
  override readonly name = 'OnboardingError';
}

export interface ByoPatientDbInput {
  /** clinic_app on the control plane. */
  control: Db;
  /** A super admin's user id (app.set_clinic_patient_db requires one). */
  superAdminId: string;
  clinicId: string;
  /** Owner/admin URL of the clinic's Postgres. Used for this check only. */
  ownerUrl: string;
  /** clinic_app URL to store. Default: ownerUrl's host/db with clinic_app and a new password. */
  appUrl?: string;
  encryptionKey: string | ClinicDbKeys;
  /** Where the DB lives, as confirmed by the owner, e.g. "Supabase ap-south-1 (Mumbai)". */
  regionNote: string;
  /** The owner confirmed the DB is in Mumbai (D-019). Must be true. */
  ownerConfirmedMumbai: boolean;
  docksDir?: string;
}

export interface ByoPatientDbResult {
  serverVersionNum: number;
  migrationsApplied: string[];
}

/** Installs the mirror-verification key derived from CLINIC_DB_ENCRYPTION_KEY (owner only). */
export async function installMirrorKey(
  ownerSql: postgres.Sql,
  encryptionKey: string | ClinicDbKeys,
): Promise<void> {
  const keys =
    typeof encryptionKey === 'string' ? await importClinicDbKeys(encryptionKey) : encryptionKey;
  await ownerSql`SELECT app.install_mirror_key(${Buffer.from(keys.mirrorKeyBytes)})`;
}

export async function onboardByoPatientDb(input: ByoPatientDbInput): Promise<ByoPatientDbResult> {
  if (input.ownerConfirmedMumbai !== true) {
    throw new OnboardingError('the owner must confirm the database is in Mumbai (D-019)');
  }
  const note = input.regionNote.trim();
  if (!/mumbai|ap-south-1|asia-south1/i.test(note)) {
    throw new OnboardingError('region note must name the Mumbai region');
  }
  const keys =
    typeof input.encryptionKey === 'string'
      ? await importClinicDbKeys(input.encryptionKey)
      : input.encryptionKey;

  const owner = postgres(input.ownerUrl, {
    max: 1,
    onnotice: () => undefined,
    connect_timeout: 15,
  });
  let appUrl: string;
  let result: ByoPatientDbResult;
  try {
    const [v] = await owner<{ n: string }[]>`SELECT current_setting('server_version_num') AS n`;
    const serverVersionNum = Number(v?.n);
    if (!(serverVersionNum >= MIN_POSTGRES_VERSION_NUM)) {
      throw new OnboardingError('patient DB must run PostgreSQL 16 or newer');
    }
    const available = await owner<{ name: string }[]>`
      SELECT name FROM pg_available_extensions WHERE name IN ${owner([...REQUIRED_PATIENT_EXTENSIONS])}`;
    const have = new Set(available.map((r) => r.name));
    const missing = REQUIRED_PATIENT_EXTENSIONS.filter((e) => !have.has(e));
    if (missing.length > 0) {
      throw new OnboardingError(`patient DB lacks required extensions: ${missing.join(', ')}`);
    }

    const migrationsApplied = await migratePatient(owner, input.docksDir ?? DOCKS_DIR);
    await installMirrorKey(owner, keys);

    if (input.appUrl) {
      appUrl = input.appUrl;
    } else {
      // base64url: no quote characters, safe inside the literal below.
      const password = randomBytes(32).toString('base64url');
      await owner.unsafe(`ALTER ROLE ${DB_ROLES.app} LOGIN PASSWORD '${password}'`);
      const u = new URL(input.ownerUrl);
      u.username = DB_ROLES.app;
      u.password = password;
      appUrl = u.toString();
    }
    result = { serverVersionNum, migrationsApplied };
  } finally {
    await owner.end({ timeout: 5 });
  }

  const app = postgres(appUrl, { max: 1, onnotice: () => undefined, connect_timeout: 15 });
  try {
    const [me] = await app<{ u: string; su: boolean; bypass: boolean }[]>`
      SELECT current_user AS u, r.rolsuper AS su, r.rolbypassrls AS bypass
        FROM pg_roles r WHERE r.rolname = current_user`;
    if (me?.u !== DB_ROLES.app || me.su || me.bypass) {
      throw new OnboardingError(
        'the stored URL must log in as clinic_app (NOSUPERUSER, NOBYPASSRLS)',
      );
    }
  } finally {
    await app.end({ timeout: 5 });
  }

  const enc = await encryptPatientDbUrl(keys, input.clinicId, appUrl);
  try {
    await withUser(input.control, { userId: input.superAdminId }, (tx) =>
      tx.execute(dsql`SELECT app.set_clinic_patient_db(${input.clinicId}::uuid, ${enc}, ${note})`),
    );
  } catch (err) {
    // Drizzle wraps the driver error ("Failed query: … params: …", L-033): never pass that text
    // on, since the params hold the encrypted URL. Report the SQLSTATE only.
    const e = err as { code?: string; cause?: { code?: string } };
    const code = e.cause?.code ?? e.code;
    if (code === '42501') throw new OnboardingError('only a super admin can set a patient DB');
    throw new OnboardingError(`storing the patient DB failed (${code ?? 'unknown'})`);
  }
  return result;
}
