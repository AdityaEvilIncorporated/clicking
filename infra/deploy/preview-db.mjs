import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const PREVIEW_CONTROL_DB = 'cos_preview_control';
export const PREVIEW_PATIENT_DB = 'cos_preview_patient';

const OPTIONAL_SECRETS = [
  'AUTH_DATABASE_URL',
  'BETTER_AUTH_SECRET',
  'BETTER_AUTH_URL',
  'WEB_ORIGIN',
  'AUTH_OTP_PROVIDER',
  'BREVO_API_KEY',
  'BREVO_FROM_EMAIL',
  'BREVO_FROM_NAME',
  'VERTEX_MODEL_ID',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
  'WA_PHONE_NUMBER_ID',
  'WA_ACCESS_TOKEN',
];

/** Replaces the database name in a Postgres URL while keeping credentials, host, port and query. */
export function deriveDbUrl(baseUrl, dbName) {
  const u = new URL(baseUrl);
  u.pathname = `/${dbName}`;
  return u.toString();
}

/** Builds a role-scoped Postgres URL (e.g. `clinic_app`) on the same host/port/query. */
export function deriveRoleUrl(baseUrl, dbName, role, password) {
  const u = new URL(baseUrl);
  u.username = role;
  u.password = password;
  u.pathname = `/${dbName}`;
  return u.toString();
}

/** Keeps only non-empty string values so missing optional secrets are never pushed as blanks. */
export function collectNonEmptySecrets(entries) {
  const out = {};
  for (const [k, v] of Object.entries(entries)) {
    if (typeof v === 'string' && v.length > 0) out[k] = v;
  }
  return out;
}

/** Builds preview Worker secret JSON (`dev_synthetic` when AI Studio key is set, else `mock`). */
export function buildPreviewWorkerSecrets(env) {
  const base = {
    APP_ENV: 'preview',
    CONTROL_DATABASE_URL: env.CONTROL_DATABASE_URL,
    DEFAULT_PATIENT_DATABASE_URL: env.DEFAULT_PATIENT_DATABASE_URL,
    CLINIC_DB_ENCRYPTION_KEY: env.CLINIC_DB_ENCRYPTION_KEY,
    GEMINI_DEV_SYNTHETIC_API_KEY: env.GEMINI_DEV_SYNTHETIC_API_KEY,
    AI_MODE: env.GEMINI_DEV_SYNTHETIC_API_KEY ? 'dev_synthetic' : 'mock',
    // Both or neither: check-files-bucket.mjs has accepted this bucket earlier in the deploy.
    ...(env.PREVIEW_FILES_BUCKET && env.PREVIEW_FILES_SA_KEY_JSON
      ? { GCS_BUCKET: env.PREVIEW_FILES_BUCKET, GCP_SA_KEY_JSON: env.PREVIEW_FILES_SA_KEY_JSON }
      : {}),
  };
  for (const key of OPTIONAL_SECRETS) base[key] = env[key];
  // The sites reach the API on their own address (pages-site.mjs), so sign-in belongs to them.
  const site = (app) => `https://dev.${env.PAGES_PROJECT_PREFIX || 'clinic-os'}-${app}.pages.dev`;
  base.BETTER_AUTH_URL ||= site('web');
  base.WEB_ORIGIN ||= `${site('web')},${site('admin')}`;
  // Never from a setting: a preview QR code must not send anyone to the live site.
  base.PUBLIC_ORIGIN = site('public');
  return collectNonEmptySecrets(base);
}

function maskAndExport(name, value, githubEnvPath) {
  process.stdout.write(`::add-mask::${value}\n`);
  appendFileSync(githubEnvPath, `${name}<<__CLINIC_EOF__\n${value}\n__CLINIC_EOF__\n`);
}

function runPsql(dbUrl, sql) {
  const res = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '-i',
      '-e',
      'DB_URL',
      'postgres:16.11-alpine',
      'sh',
      '-c',
      'psql -v ON_ERROR_STOP=1 -qtA --dbname="$DB_URL"',
    ],
    {
      input: sql,
      env: { ...process.env, DB_URL: dbUrl },
      encoding: 'utf8',
    },
  );
  if (res.status !== 0) {
    throw new Error(`preview psql command failed (exit ${String(res.status ?? 1)})`);
  }
  return res.stdout;
}

function ensureDatabases(previewUrl, githubEnvPath) {
  for (const dbName of [PREVIEW_CONTROL_DB, PREVIEW_PATIENT_DB]) {
    const exists = runPsql(
      previewUrl,
      `SELECT 1 FROM pg_database WHERE datname = '${dbName}';`,
    ).trim();
    if (exists !== '1') {
      runPsql(previewUrl, `CREATE DATABASE ${dbName};`);
      process.stdout.write(`created preview database ${dbName}\n`);
    } else {
      process.stdout.write(`preview database ${dbName} exists\n`);
    }
  }
  maskAndExport(
    'CONTROL_OWNER_DATABASE_URL',
    deriveDbUrl(previewUrl, PREVIEW_CONTROL_DB),
    githubEnvPath,
  );
  maskAndExport(
    'PATIENT_OWNER_DATABASE_URL',
    deriveDbUrl(previewUrl, PREVIEW_PATIENT_DB),
    githubEnvPath,
  );
}

function provisionAppRole(previewUrl, githubEnvPath) {
  const appPassword = randomBytes(32).toString('hex');
  const authPassword = randomBytes(32).toString('hex');
  process.stdout.write(`::add-mask::${appPassword}\n`);
  process.stdout.write(`::add-mask::${authPassword}\n`);
  runPsql(
    previewUrl,
    `ALTER ROLE clinic_app WITH LOGIN PASSWORD '${appPassword}';\nALTER ROLE clinic_auth WITH LOGIN PASSWORD '${authPassword}';`,
  );
  maskAndExport(
    'CONTROL_DATABASE_URL',
    deriveRoleUrl(previewUrl, PREVIEW_CONTROL_DB, 'clinic_app', appPassword),
    githubEnvPath,
  );
  maskAndExport(
    'DEFAULT_PATIENT_DATABASE_URL',
    deriveRoleUrl(previewUrl, PREVIEW_PATIENT_DB, 'clinic_app', appPassword),
    githubEnvPath,
  );
  maskAndExport(
    'AUTH_DATABASE_URL',
    deriveRoleUrl(previewUrl, PREVIEW_CONTROL_DB, 'clinic_auth', authPassword),
    githubEnvPath,
  );
  process.stdout.write('preview clinic_app and clinic_auth logins provisioned\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  if (mode === 'worker-secrets') {
    process.stdout.write(JSON.stringify(buildPreviewWorkerSecrets(process.env)));
    process.exit(0);
  }
  const previewUrl = process.env.PREVIEW_DATABASE_URL;
  const githubEnv = process.env.GITHUB_ENV;
  if (!previewUrl || !githubEnv) {
    process.stderr.write('PREVIEW_DATABASE_URL and GITHUB_ENV are required\n');
    process.exit(1);
  }
  if (mode === 'prepare') {
    ensureDatabases(previewUrl, githubEnv);
  } else if (mode === 'provision-app-role') {
    provisionAppRole(previewUrl, githubEnv);
  } else {
    process.stderr.write('usage: preview-db.mjs <prepare|provision-app-role|worker-secrets>\n');
    process.exit(2);
  }
}
