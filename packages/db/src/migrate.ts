import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Sql } from 'postgres';

/** Plain, ordered SQL migrations in packages/db/migrations (NNNN_name.sql). */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));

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
export async function migrate(sql: Sql, dir = MIGRATIONS_DIR): Promise<string[]> {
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
        if (done.has(name)) continue;
        const body = await readFile(`${dir}/${name}`, 'utf8');
        await conn.unsafe('BEGIN');
        try {
          await conn.unsafe(body);
          await conn`INSERT INTO public.schema_migrations (name) VALUES (${name})`;
          await conn.unsafe('COMMIT');
        } catch (err) {
          await conn.unsafe('ROLLBACK');
          throw new Error(`migration ${name} failed: ${(err as Error).message}`, { cause: err });
        }
        applied.push(name);
      }
    } finally {
      await conn`SELECT pg_advisory_unlock(${LOCK_KEY})`.catch(() => undefined);
      conn.release();
    }
  });
  return applied;
}
