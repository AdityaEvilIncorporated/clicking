import { sql as dsql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import * as schema from './schema';

export { sql } from 'drizzle-orm';

export type Schema = typeof schema;
export type Db = PostgresJsDatabase<Schema>;
/** The transaction handle passed to withClinic / withUser callbacks. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface DbHandle {
  db: Db;
  /** Raw postgres.js client, for shutdown (`await handle.sql.end()`). */
  sql: Sql;
}

/**
 * Connects with a plain DATABASE_URL (vanilla Postgres 16, AGENTS A1.4). The API must use the
 * clinic_app role's URL. `prepare: false` keeps it compatible with PgBouncer transaction mode.
 */
export function createDb(databaseUrl: string, options: { max?: number } = {}): DbHandle {
  const sql = postgres(databaseUrl, {
    max: options.max ?? 10,
    prepare: false,
    onnotice: () => undefined,
  });
  return { sql, db: drizzle(sql, { schema }) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, name: string): void {
  if (!UUID.test(value)) throw new TypeError(`${name} must be a uuid`);
}

export interface UserContext {
  userId: string;
}

export interface ClinicContext extends UserContext {
  clinicId: string;
}

/**
 * Runs `fn` in one transaction as the signed-in user, with no clinic selected. RLS then shows
 * the user's own row and memberships (for the clinic picker) and the platform catalogue.
 */
export async function withUser<T>(
  db: Db,
  ctx: UserContext,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  assertUuid(ctx.userId, 'userId');
  return db.transaction(async (tx) => {
    await tx.execute(
      dsql`SELECT set_config('app.user_id', ${ctx.userId}, true), set_config('app.clinic_id', '', true)`,
    );
    return fn(tx);
  });
}

/**
 * Runs `fn` in one transaction scoped to a clinic (D-012). Sets `app.user_id` and `app.clinic_id`
 * with set_config(..., true), i.e. SET LOCAL, so the values die with the transaction and are safe
 * behind PgBouncer in transaction mode. RLS only honours the clinic if the user is an active
 * member of it, so a wrong clinicId returns nothing rather than another clinic's data.
 */
export async function withClinic<T>(
  db: Db,
  ctx: ClinicContext,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  assertUuid(ctx.userId, 'userId');
  assertUuid(ctx.clinicId, 'clinicId');
  return db.transaction(async (tx) => {
    await tx.execute(
      dsql`SELECT set_config('app.user_id', ${ctx.userId}, true), set_config('app.clinic_id', ${ctx.clinicId}, true)`,
    );
    return fn(tx);
  });
}
