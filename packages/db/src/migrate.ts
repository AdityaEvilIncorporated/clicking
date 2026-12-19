import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Sql } from 'postgres';

/** Plain, ordered SQL migrations in packages/db/migrations (NNNN_name.sql). */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
/** Repo-level docks/ folder: each dock keeps its own `db/migrations/NNNN_*.sql` (T-006). */
export const DOCKS_DIR = fileURLToPath(new URL('../../../docks/', import.meta.url));

const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;
/** Arbitrary constant so two deploys never migrate at once. */
const LOCK_KEY = 5_005_005;

export async function listMigrations(dir = MIGRATIONS_DIR): Promise<string[]> {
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
  dir = MIGRATIONS_DIR,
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
 * Core migrations first, then every dock's own migrations, recorded as
 * `docks/<id>/NNNN_name.sql` so dock and core numbering never collide.
 */
export async function migrateAll(sql: Sql, docksDir = DOCKS_DIR): Promise<string[]> {
  const applied = await migrate(sql);
  for (const { dockId, dir } of await listDockMigrationDirs(docksDir)) {
    applied.push(...(await migrate(sql, dir, { recordPrefix: `docks/${dockId}/` })));
  }
  return applied;
}

/** Applies each dock's synthetic `db/seed.sql` (idempotent by contract), in dock-id order. */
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
