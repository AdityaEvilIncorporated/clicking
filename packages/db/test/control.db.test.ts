import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { createDb } from '../src/client';
import { decryptPatientDbUrl } from '../src/crypto';
import { onboardByoPatientDb, OnboardingError } from '../src/onboarding';
import { ADMIN_URLS, BYO_OWNER_URL, CONTROL_APP_URL, MIGRATOR } from './env';
import { buildWorld, DEV_CLINIC_DB_ENCRYPTION_KEY, openStack, testKeys, type World } from './world';

/*
 * D-024 placement and hardening (T-018):
 *   - no PHI table (or PHI-shaped column) exists in the control plane;
 *   - the Supabase hardening migration leaves `anon`/`authenticated` with nothing;
 *   - BYO onboarding checks the DB, migrates it, and stores only an encrypted clinic_app URL.
 */

const s = openStack();
const control = createDb(CONTROL_APP_URL, { max: 1 });
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
});
afterAll(async () => {
  await Promise.all([s.end(), control.sql.end()]);
});

const PHI_TABLES = [
  'patients',
  'consents',
  'encounters',
  'prescriptions',
  'audit_logs',
  'event_outbox',
  'drugs_master',
  'alias_phonetics',
  'doctor_formulary',
  'salts',
  'allergy_groups',
  'salt_reviews',
  'drug_lists',
  'drug_list_rows',
];

describe('no PHI in the control plane', () => {
  it('none of the patient-DB tables, and no dk_ table, exists in the control plane', async () => {
    const rows = await s.control<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
       WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
         AND (table_name IN ${s.control(PHI_TABLES)} OR table_name LIKE 'dk\\_%')`;
    expect(rows).toEqual([]);
  });

  it('no control-plane column looks like patient data', async () => {
    const rows = await s.control<{ c: string }[]>`
      SELECT table_name || '.' || column_name AS c FROM information_schema.columns
       WHERE table_schema = 'public'
         AND column_name ~ '(patient_id|phone|allerg|abha|vitals|structured_rx|transcript|weight|diagnos)'`;
    expect(rows.map((r) => r.c)).toEqual([]);
  });

  it('the patient DB holds no people or entitlement tables (only the mirrors)', async () => {
    const rows = await s.patient<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
         AND table_name IN ('users', 'sessions', 'accounts', 'verifications', 'clinics',
                            'clinic_memberships', 'plans', 'plan_docks', 'clinic_subscriptions',
                            'clinic_dock_overrides', 'usage_meters', 'feature_flags', 'docks')`;
    expect(rows).toEqual([]);
  });
});

describe('Supabase hardening (anon / authenticated)', () => {
  // Explicit grants only: PUBLIC keeps USAGE on schema public (PG15+ default), which reaches no
  // table without a table grant.
  it('the API roles keep no privilege on schema public, tables, sequences or functions', async () => {
    const [r] = await s.patient<
      { schema_usage: boolean; tables: number; seqs: number; funcs: number; defaults: number }[]
    >`
      SELECT EXISTS (SELECT 1 FROM pg_namespace n, aclexplode(n.nspacl) a
                      WHERE n.nspname IN ('public', 'app')
                        AND a.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon', 'authenticated'))) AS schema_usage,
             (SELECT count(*)::int FROM information_schema.role_table_grants
               WHERE grantee IN ('anon', 'authenticated') AND table_schema = 'public') AS tables,
             (SELECT count(*)::int FROM information_schema.role_usage_grants
               WHERE grantee IN ('anon', 'authenticated') AND object_schema = 'public') AS seqs,
             (SELECT count(*)::int FROM information_schema.role_routine_grants
               WHERE grantee IN ('anon', 'authenticated') AND routine_schema IN ('public', 'app')) AS funcs,
             (SELECT count(*)::int FROM pg_default_acl d
               WHERE d.defaclrole = (SELECT oid FROM pg_roles WHERE rolname = ${MIGRATOR})
                 AND array_to_string(d.defaclacl, ',') ~ '(^|,)(anon|authenticated)=') AS defaults`;
    expect(r).toEqual({ schema_usage: false, tables: 0, seqs: 0, funcs: 0, defaults: 0 });
  });

  it('a table created later by the owner is not granted to them either', async () => {
    await s.patient.unsafe('CREATE TABLE IF NOT EXISTS public.hardening_probe (id int)');
    try {
      const [r] = await s.patient`
        SELECT has_table_privilege('anon', 'public.hardening_probe', 'SELECT') AS anon,
               has_table_privilege('authenticated', 'public.hardening_probe', 'SELECT') AS auth`;
      expect(r).toEqual({ anon: false, auth: false });
    } finally {
      await s.patient.unsafe('DROP TABLE public.hardening_probe');
    }
  });

  it('is a no-op where the roles do not exist (control server has no anon role)', async () => {
    const [r] =
      await s.control`SELECT count(*)::int AS n FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`;
    expect(r?.n).toBe(0);
    const [m] =
      await s.control`SELECT count(*)::int AS n FROM schema_migrations WHERE name = 'control/0005_supabase_hardening.sql'`;
    expect(m?.n).toBe(1);
  });
});

describe('BYO patient DB onboarding', () => {
  const base = () => ({
    control: control.db,
    superAdminId: w.superAdminId,
    clinicId: w.a.clinicId,
    ownerUrl: BYO_OWNER_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    regionNote: 'Test: local stand-in for a Supabase ap-south-1 (Mumbai) project',
    ownerConfirmedMumbai: true,
  });

  it('refuses without the owner confirming Mumbai, or with a non-Mumbai region note', async () => {
    await expect(
      onboardByoPatientDb({ ...base(), ownerConfirmedMumbai: false }),
    ).rejects.toBeInstanceOf(OnboardingError);
    await expect(onboardByoPatientDb({ ...base(), regionNote: 'us-east-1' })).rejects.toThrow(
      /Mumbai/,
    );
  });

  it('requires Postgres 16+ and pg_trgm, fuzzystrmatch, pgcrypto', async () => {
    const { MIN_POSTGRES_VERSION_NUM, REQUIRED_PATIENT_EXTENSIONS } =
      await import('../src/onboarding');
    expect(MIN_POSTGRES_VERSION_NUM).toBe(160000);
    expect([...REQUIRED_PATIENT_EXTENSIONS]).toEqual(['pg_trgm', 'fuzzystrmatch', 'pgcrypto']);
  });

  it('checks, migrates (idempotent), and stores the encrypted clinic_app URL as a super admin', async () => {
    const res = await onboardByoPatientDb({
      ...base(),
      // Keep the shared dev password for clinic_app (the BYO test DB shares a server with control).
      appUrl: BYO_OWNER_URL.replace(`${MIGRATOR}:`, 'clinic_app:'),
    });
    expect(res.serverVersionNum).toBeGreaterThanOrEqual(160000);
    expect(res.migrationsApplied).toEqual([]); // global setup already migrated it
    const [row] = await s.control<{ enc: string; note: string; verified: boolean }[]>`
      SELECT patient_db_url_enc AS enc, patient_db_region_note AS note, patient_db_verified_at IS NOT NULL AS verified
        FROM clinics WHERE id = ${w.a.clinicId}`;
    expect(row?.enc).toMatch(/^v1\./);
    expect(row?.enc).not.toContain('postgres');
    expect(row?.note).toMatch(/Mumbai/);
    expect(row?.verified).toBe(true);
    expect(await decryptPatientDbUrl(await testKeys(), w.a.clinicId, row?.enc ?? '')).toContain(
      '/clinic_os_test_byo',
    );
  });

  it('refuses to store a URL that logs in as anything but a plain clinic_app', async () => {
    await expect(onboardByoPatientDb({ ...base(), appUrl: BYO_OWNER_URL })).rejects.toThrow(
      /clinic_app/,
    );
  });

  it('only a super admin can set a patient DB', async () => {
    await expect(
      onboardByoPatientDb({
        ...base(),
        superAdminId: w.a.ownerId,
        appUrl: BYO_OWNER_URL.replace(`${MIGRATOR}:`, 'clinic_app:'),
      }),
    ).rejects.toThrow(/super admin/);
  });

  it('works on a fresh empty database: migrations run and clinic_app gets a generated password', async () => {
    // A brand-new database on the patient server, owned by the (non-superuser) migrator.
    const admin = postgres(ADMIN_URLS[1] ?? '', { max: 1, onnotice: () => undefined });
    const name = 'clinic_os_test_byo_fresh';
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.unsafe(`CREATE DATABASE ${name} OWNER ${MIGRATOR}`);
    } finally {
      await admin.end();
    }
    const ownerUrl = new URL(BYO_OWNER_URL);
    const patientServer = new URL(ADMIN_URLS[1] ?? '');
    ownerUrl.host = patientServer.host;
    ownerUrl.pathname = `/${name}`;
    // clinic_app's password is cluster-wide: save the dev one and put it back afterwards.
    const res = await onboardByoPatientDb({
      ...base(),
      clinicId: w.b.clinicId,
      ownerUrl: ownerUrl.toString(),
    });
    try {
      expect(res.migrationsApplied[0]).toBe('patient/0001_extensions_roles.sql');
      expect(res.migrationsApplied).toContain('docks/hello-dock/0001_init.sql');
      const [row] = await s.control<
        { enc: string }[]
      >`SELECT patient_db_url_enc AS enc FROM clinics WHERE id = ${w.b.clinicId}`;
      const url = await decryptPatientDbUrl(await testKeys(), w.b.clinicId, row?.enc ?? '');
      expect(new URL(url).username).toBe('clinic_app');
      expect(new URL(url).password).not.toBe('dev_only_not_secret');
      const app = postgres(url, { max: 1, onnotice: () => undefined });
      try {
        const [k] = await app`SELECT current_database() AS d`;
        expect(k?.d).toBe(name);
      } finally {
        await app.end();
      }
    } finally {
      const fix = postgres(ownerUrl.toString(), { max: 1, onnotice: () => undefined });
      await fix
        .unsafe(`ALTER ROLE clinic_app PASSWORD 'dev_only_not_secret'`)
        .finally(() => fix.end());
      await s.control`UPDATE clinics SET patient_db_url_enc = NULL, patient_db_region_note = NULL, patient_db_verified_at = NULL WHERE id = ${w.b.clinicId}`;
    }
  });
});
