import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Sql } from 'postgres';

/** Control-plane migrations (D-024): clinics, users, auth, memberships, plans, docks, entitlements. */
export const CONTROL_MIGRATIONS_DIR = fileURLToPath(
  new URL('../migrations/control/', import.meta.url),
);
/** Patient-DB migrations (D-024): patients … drug master, mirrors; also every BYO patient DB. */
export const PATIENT_MIGRATIONS_DIR = fileURLToPath(
  new URL('../migrations/patient/', import.meta.url),
);
/** Repo-level docks/ folder: each dock keeps its own `db/migrations/NNNN_*.sql` (T-006). */
export const DOCKS_DIR = fileURLToPath(new URL('../../../docks/', import.meta.url));

const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;
/** Arbitrary constant so two deploys never migrate at once. */
const LOCK_KEY = 5_005_005;

export async function listMigrations(dir: string): Promise<string[]> {
  const files = await readdir(dir);
  return files.filter((f) => MIGRATION_FILE.test(f)).sort();
}

/**
 * Applies pending migrations, each in its own transaction, recording them in
 * public.schema_migrations. Run as the migration owner role, never as clinic_app.
 * Returns the names applied in this run.
 */
export async function migrate(
  sql: Sql,
  dir: string,
  options: { recordPrefix?: string } = {},
): Promise<string[]> {
  const prefix = options.recordPrefix ?? '';
  const applied: string[] = [];
  await sql.reserve().then(async (conn) => {
    try {
      await conn`SELECT pg_advisory_lock(${LOCK_KEY})`;
      await conn`
        CREATE TABLE IF NOT EXISTS public.schema_migrations (
          name text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )`;
      await conn`REVOKE ALL ON public.schema_migrations FROM PUBLIC`;
      const done = new Set(
        (await conn<{ name: string }[]>`SELECT name FROM public.schema_migrations`).map(
          (r) => r.name,
        ),
      );
      for (const name of await listMigrations(dir)) {
        const record = `${prefix}${name}`;
        if (done.has(record)) continue;
        const body = await readFile(`${dir}/${name}`, 'utf8');
        await conn.unsafe('BEGIN');
        try {
          await conn.unsafe(body);
          await conn`INSERT INTO public.schema_migrations (name) VALUES (${record})`;
          await conn.unsafe('COMMIT');
        } catch (err) {
          await conn.unsafe('ROLLBACK');
          throw new Error(`migration ${record} failed: ${(err as Error).message}`, { cause: err });
        }
        applied.push(record);
      }
    } finally {
      await conn`SELECT pg_advisory_unlock(${LOCK_KEY})`.catch(() => undefined);
      conn.release();
    }
  });
  return applied;
}

/** Dock ids that have a `db/migrations` folder, sorted (so the order is stable everywhere). */
export async function listDockMigrationDirs(
  docksDir = DOCKS_DIR,
): Promise<{ dockId: string; dir: string }[]> {
  if (!existsSync(docksDir)) return [];
  const entries = await readdir(docksDir, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory() && existsSync(`${docksDir}/${e.name}/db/migrations`))
    .map((e) => ({ dockId: e.name, dir: `${docksDir}/${e.name}/db/migrations` }))
    .sort((a, b) => a.dockId.localeCompare(b.dockId));
}

/**
 * Control plane: `control/NNNN_*.sql`, then each dock's `db/catalog.sql` (its row in the dock
 * catalogue; idempotent INSERT … ON CONFLICT, applied on every run).
 */
export async function migrateControl(sql: Sql, docksDir = DOCKS_DIR): Promise<string[]> {
  const applied = await migrate(sql, CONTROL_MIGRATIONS_DIR, { recordPrefix: 'control/' });
  for (const { dockId } of await listDockDirs(docksDir)) {
    const file = `${docksDir}/${dockId}/db/catalog.sql`;
    if (!existsSync(file)) continue;
    await sql.begin((tx) => tx.unsafe(readFileSync(file, 'utf8')));
  }
  return applied;
}

/**
 * A patient DB (the shared one or a BYO one): `patient/NNNN_*.sql`, then every dock's own
 * `db/migrations` (dk_* tables), recorded as `docks/<id>/NNNN_name.sql`.
 */
export async function migratePatient(sql: Sql, docksDir = DOCKS_DIR): Promise<string[]> {
  const applied = await migrate(sql, PATIENT_MIGRATIONS_DIR, { recordPrefix: 'patient/' });
  for (const { dockId, dir } of await listDockMigrationDirs(docksDir)) {
    applied.push(...(await migrate(sql, dir, { recordPrefix: `docks/${dockId}/` })));
  }
  return applied;
}

/** Docks with a `db/` folder, sorted. */
async function listDockDirs(docksDir: string): Promise<{ dockId: string }[]> {
  if (!existsSync(docksDir)) return [];
  const entries = await readdir(docksDir, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory() && existsSync(`${docksDir}/${e.name}/db`))
    .map((e) => ({ dockId: e.name }))
    .sort((a, b) => a.dockId.localeCompare(b.dockId));
}

/** Applies each dock's synthetic `db/seed.sql` to a patient DB (idempotent by contract). */
export async function seedDocks(sql: Sql, docksDir = DOCKS_DIR): Promise<string[]> {
  const seeded: string[] = [];
  for (const { dockId } of await listDockMigrationDirs(docksDir)) {
    const file = `${docksDir}/${dockId}/db/seed.sql`;
    if (!existsSync(file)) continue;
    const body = await readFile(file, 'utf8');
    if (body.replace(/--.*$/gm, '').trim() === '') continue;
    await sql.begin((tx) => tx.unsafe(body));
    seeded.push(dockId);
  }
  return seeded;
}
