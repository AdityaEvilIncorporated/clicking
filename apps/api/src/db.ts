import { createDb, type DbHandle } from '@clinic-os/db/client';

/** The slice of the Workers ExecutionContext we need (keeps this testable outside workerd). */
export interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

/**
 * Runs `fn` with a database handle that lives for one request (T-015).
 *
 * Workers can't share sockets between requests, so each request opens its own postgres.js
 * client over a Workers TCP socket (`cloudflare:sockets`, used by postgres.js's `workerd` build)
 * with a single connection, and closes it after the response via `waitUntil` (or before
 * returning when there is no execution context, e.g. `app.request` in tests). Use
 * `withClinic` / `withUser` from `@clinic-os/db/client` inside `fn`, so RLS context is set with
 * SET LOCAL in a transaction (D-012, D-014).
 */
export async function withRequestDb<T>(
  databaseUrl: string | undefined,
  ctx: WaitUntil | undefined,
  fn: (handle: DbHandle) => Promise<T>,
): Promise<T> {
  if (!databaseUrl) throw new Error('DATABASE_URL is not configured');
  const handle = createDb(databaseUrl, { max: 1 });
  try {
    return await fn(handle);
  } finally {
    const closing = handle.sql.end({ timeout: 5 });
    // In workerd close after the response; elsewhere (tests, app.request) close before returning.
    if (ctx) ctx.waitUntil(closing);
    else await closing;
  }
}
