import { sql as dsql, type SQL, type SQLWrapper } from 'drizzle-orm';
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

type Parse = (text: string) => unknown;
const number: Parse = (x) => Number(x);
/**
 * Array types that postgres.js should know: [array oid, how to read one item]. These numbers are
 * fixed in every Postgres. Left to itself, postgres.js asks for them on each new connection.
 * Arrays of dates and numerics stay text, as drizzle sets them.
 */
const ARRAY_TYPES: readonly [number, Parse?][] = [
  [1000, (x) => x === 't'], // boolean
  [1005, number], // smallint
  [1007, number], // integer
  [1028, number], // oid
  [1021, number], // real
  [1022, number], // double precision
  [1016], // bigint, as text like a single one
  [1002], // "char"
  [1003], // name
  [1009], // text
  [1014], // char(n)
  [1015], // varchar
  [2951], // uuid
  [199, (x) => JSON.parse(x) as unknown], // json
  [3807, (x) => JSON.parse(x) as unknown], // jsonb
];

/** One piece of an array's text: a brace, a quoted item, or a bare item. */
const ARRAY_PIECE = /[{}]|"((?:[^"\\]|\\.)*)"|([^{},"]+)/gs;

function readArray(text: string, item: Parse = (x) => x): unknown[] {
  const top: unknown[] = [];
  const open = [top];
  // Postgres writes the bounds first ("[0:1]={1,2}") when they do not start at 1.
  for (const [piece, quoted, bare] of text.slice(text.indexOf('{')).matchAll(ARRAY_PIECE)) {
    const list = open.at(-1) ?? top;
    if (piece === '{') {
      const inner: unknown[] = [];
      list.push(inner);
      open.push(inner);
    } else if (piece === '}') {
      open.pop();
    } else if (quoted !== undefined) {
      list.push(item(quoted.replace(/\\(.)/gs, '$1')));
    } else if (bare !== undefined) {
      list.push(bare === 'NULL' ? null : item(bare));
    }
  }
  return top[0] as unknown[];
}

function writeArray(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const items = value.map((x: unknown) => {
    if (Array.isArray(x)) return writeArray(x);
    if (x === null) return 'null';
    if (x === undefined) throw new TypeError('undefined is not allowed in an array');
    const text = typeof x === 'object' ? JSON.stringify(x) : String(x);
    return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  });
  return `{${items.join(',')}}`;
}

const arrayTypes = Object.fromEntries(
  ARRAY_TYPES.map(([oid, item]) => [
    `array_${oid}`,
    {
      to: oid,
      from: [oid],
      serialize: writeArray,
      parse: (text: string) => readArray(text, item),
    },
  ]),
);

/**
 * Connects with a plain DATABASE_URL (vanilla Postgres 16, AGENTS A1.4). The API must use the
 * clinic_app role's URL. `prepare: false` keeps it compatible with PgBouncer transaction mode.
 */
export function createDb(
  databaseUrl: string,
  options: { max?: number; idleSeconds?: number } = {},
): DbHandle {
  const sql = postgres(databaseUrl, {
    max: options.max ?? 10,
    prepare: false,
    fetch_types: false,
    types: arrayTypes,
    ...(options.idleSeconds ? { idle_timeout: options.idleSeconds } : {}),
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
  first?: FirstRead,
): Promise<T> {
  assertUuid(ctx.userId, 'userId');
  assertUuid(ctx.clinicId, 'clinicId');
  return db.transaction(async (tx) => {
    const also = first ? dsql`, ${first.value} AS first_read` : dsql``;
    const rows = await tx.execute<{ first_read: unknown }>(
      dsql`SELECT set_config('app.user_id', ${ctx.userId}, true), set_config('app.clinic_id', ${ctx.clinicId}, true)${also}`,
    );
    first?.check(rows[0]?.first_read);
    return fn(tx);
  });
}

/** A value read in the same statement that sets the clinic. `check` throws to stop before `fn`. */
export interface FirstRead {
  /** One SQL value that does not depend on the user or clinic settings. */
  value: SQL;
  check(value: unknown): void;
}

export type Row = Record<string, unknown>;

/** Values become part of the text: only checked uuids and constants of our own may be in there. */
const send = (db: Db, queries: readonly SQLWrapper[]) =>
  db.execute(dsql.join([...queries], dsql.raw('; ')).inlineParams());

/**
 * Reads that belong together, sent as ONE message (T-117). Postgres runs such a message as one
 * transaction, so the user and clinic settings end with it, as in withClinic. The settings are a
 * statement of their own before the reads, so RLS sees them. Returns the rows of each query.
 *
 * The queries' values are written into the text: pass only uuids that were checked and constants
 * from the code, never something a person typed.
 */
export async function readTogether(
  db: Db,
  ctx: { userId: string; clinicId: string | null },
  queries: readonly SQLWrapper[],
): Promise<Row[][]> {
  assertUuid(ctx.userId, 'userId');
  if (ctx.clinicId !== null) assertUuid(ctx.clinicId, 'clinicId');
  const settings = dsql`SELECT set_config('app.user_id', ${ctx.userId}, true), set_config('app.clinic_id', ${ctx.clinicId ?? ''}, true)`;
  const results = (await send(db, [settings, ...queries])) as unknown as Row[][];
  return results.slice(1);
}

/** Stands in for a transaction: notes the queries and answers each with `rowsFor`. */
const standIn = (rowsFor: (query: SQLWrapper) => Row[]): Tx =>
  ({
    execute: (query: SQLWrapper) =>
      new Promise((resolve) => {
        resolve(rowsFor(query));
      }),
  }) as unknown as Tx;

export interface PlannedRead<T> {
  queries: SQLWrapper[];
  /** The function's real answer, from the rows of `queries` in the same order. */
  finish(rows: readonly Row[][]): Promise<T>;
}

/**
 * Makes an existing read function part of readTogether() without copying its SQL. It must only use
 * `tx.execute`, and always send the same queries whatever their rows are: it runs once on empty
 * rows to learn the queries, and once more on the real ones. Any difference is an error.
 */
export async function planRead<T>(read: (tx: Tx) => Promise<T>): Promise<PlannedRead<T>> {
  const queries: SQLWrapper[] = [];
  await read(
    standIn((query) => {
      queries.push(query);
      return [];
    }),
  );
  return {
    queries,
    async finish(rows) {
      let used = 0;
      const answer = await read(
        standIn(() => {
          const next = rows[used++];
          if (!next) throw new Error('planRead: more queries than planned');
          return next;
        }),
      );
      if (used !== queries.length) throw new Error('planRead: fewer queries than planned');
      return answer;
    },
  };
}

/**
 * A handle whose transactions go out as one message, all or nothing (T-117). For writes that never
 * look at a result: every query gets no rows. The rule for values is the same as in readTogether.
 */
export function inOneMessage(db: Db): Db {
  return {
    transaction: async <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => {
      const queries: SQLWrapper[] = [];
      const result = await fn(
        standIn((query) => {
          queries.push(query);
          return [];
        }),
      );
      await send(db, queries);
      return result;
    },
  } as unknown as Db;
}
