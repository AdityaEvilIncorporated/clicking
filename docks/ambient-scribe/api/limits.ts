import type { ObjectStorage } from '@clinic-os/station/storage';

/*
 * No request may wait without a limit (T-112). A Worker request has ONE connection to the clinic's
 * patient DB, and with the Postgres storage fallback the files live there too. So:
 *   - storage is never called inside a repo transaction (it would wait for that same connection);
 *   - every database step and storage call goes through withLimit, and a wait that runs out is a
 *     BusyError: 504 `busy`, which the browser retries.
 */

/** One database step: waiting for the connection, for row locks, and its queries. */
export const DB_WAIT_MS = 5_000;
/** One storage call (a bundle can be ~11 MB). */
export const STORAGE_WAIT_MS = 10_000;

/** A wait ran out. Nothing is known to be lost: the same request can be sent again. */
export class BusyError extends Error {
  override readonly name = 'BusyError';
  constructor() {
    super('busy');
  }
}

export interface Limit {
  /** Throws once the time is up. Call before committing, so late work rolls back. */
  check(): void;
  /** Ends the countdown (what follows has its own limits). */
  stop(): void;
}

/** Runs `start` and rejects with BusyError after `ms`, even if it never settles. */
export async function withLimit<T>(ms: number, start: (limit: Limit) => Promise<T>): Promise<T> {
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(new BusyError());
    }, ms);
  });
  const stop = () => {
    if (timer !== null) clearTimeout(timer);
  };
  const check = () => {
    if (expired) throw new BusyError();
  };
  try {
    return await Promise.race([start({ check, stop }), timeout]);
  } finally {
    stop();
  }
}

/** lock_not_available and query_canceled (lock_timeout / statement_timeout), however wrapped. */
export function isDbTimeout(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && depth < 4; depth += 1) {
    const code = (e as { code?: unknown }).code;
    if (code === '55P03' || code === '57014') return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** The same storage with every call limited to `ms`. */
export function limitStorage(storage: ObjectStorage, ms = STORAGE_WAIT_MS): ObjectStorage {
  return {
    kind: storage.kind,
    put: (key, body, options) => withLimit(ms, () => storage.put(key, body, options)),
    get: (key) => withLimit(ms, () => storage.get(key)),
    head: (key) => withLimit(ms, () => storage.head(key)),
    delete: (key) => withLimit(ms, () => storage.delete(key)),
    list: (prefix) => withLimit(ms, () => storage.list(prefix)),
  };
}
