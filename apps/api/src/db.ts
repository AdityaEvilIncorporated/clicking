import { createDb, type Db, type DbHandle } from '@clinic-os/db/client';
import { createClinicDbRouter, type ClinicDbRouter } from '@clinic-os/db/router';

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
  if (!databaseUrl) throw new Error('CONTROL_DATABASE_URL is not configured');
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

export interface RequestDbs {
  /** clinic_app on the control plane (entitlements, memberships). */
  control: DbHandle;
  /** getClinicDb / withClinic on the clinic's own patient DB (T-018). */
  clinicDb: ClinicDbRouter;
  /** Default shared patient DB (used as fallback for public opaque token lookups). */
  getDefaultPatientDb(): Db;
}

/**
 * withRequestDb for both databases (D-024, T-018): one control-plane connection plus a router
 * that opens at most one connection to each patient DB the request touches. All are closed after
 * the response. Patient DB URLs are decrypted in memory only and never logged.
 */
export async function withRequestDbs<T>(
  urls: {
    control: string | undefined;
    defaultPatient: string | undefined;
    encryptionKey: string | undefined;
  },
  ctx: WaitUntil | undefined,
  fn: (dbs: RequestDbs) => Promise<T>,
): Promise<T> {
  if (!urls.defaultPatient) throw new Error('DEFAULT_PATIENT_DATABASE_URL is not configured');
  if (!urls.encryptionKey) throw new Error('CLINIC_DB_ENCRYPTION_KEY is not configured');
  const { defaultPatient, encryptionKey } = urls;
  return withRequestDb(urls.control, ctx, async (control) => {
    const clinicDb = createClinicDbRouter({
      control: control.db,
      defaultPatientDatabaseUrl: defaultPatient,
      encryptionKey,
      maxPools: 2,
      poolSize: 1,
    });
    const defaultPatientRef: { handle: DbHandle | null } = { handle: null };
    const getDefaultPatientDb = (): Db => {
      defaultPatientRef.handle ??= createDb(defaultPatient, { max: 1 });
      return defaultPatientRef.handle.db;
    };
    try {
      return await fn({ control, clinicDb, getDefaultPatientDb });
    } finally {
      const closings: Promise<unknown>[] = [clinicDb.close()];
      if (defaultPatientRef.handle) {
        closings.push(defaultPatientRef.handle.sql.end({ timeout: 5 }));
      }
      const closing = Promise.all(closings);
      if (ctx) ctx.waitUntil(closing);
      else await closing;
    }
  });
}
