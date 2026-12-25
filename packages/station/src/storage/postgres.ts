import type { Tx } from '@clinic-os/db/client';
import { sql, type SQL } from 'drizzle-orm';
import {
  base64ToBytes,
  bytesToBase64,
  decryptObject,
  deriveStorageKey,
  encryptObject,
  type StorageKey,
} from './postgres-crypto';
import {
  assertValidKey,
  assertValidPrefix,
  DEFAULT_CONTENT_TYPE,
  StorageKeyError,
  toBytes,
  type ObjectMeta,
  type ObjectStorage,
  type PutOptions,
} from './types';

/*
 * Encrypted object storage in the clinic's patient DB (T-029, D-031 no-Google fallback).
 * Same ObjectStorage interface as the GCS adapter; patient 0010 holds the tables.
 *
 *   put(key, body) ─ key rules + clinic segment + size caps ─► AES-256-GCM (HKDF `storage` key,
 *   AAD = key + content type) ─► one clinic-scoped transaction (RLS: clinic_id =
 *   app.current_clinic_id()) ─► storage_objects | storage_transient (raw audio)
 *
 * - Keys are `<root>/<clinicId>/<rest>`, e.g. `clinics/<id>/rx/<uuid>.pdf` or T-020's
 *   `scribe-audio/<id>/<session>/a-<ms>.bin`. Raw audio (isTransientKey: `scribe-audio/…` and
 *   `clinics/<id>/audio/…`) goes to storage_transient, whose rows backups never copy.
 * - createPostgresStorage: one adapter per clinic and request. `run` must open a transaction
 *   scoped to that clinic, e.g. `(fn) => router.withClinic({ userId, clinicId }, fn)`. RLS
 *   refuses anything else.
 * - createPostgresAudioSweeper: the 5-minute wipe's cron (T-020 runSweep), across clinics, as
 *   the narrow clinic_storage_sweeper role: raw-audio keys only, list/head/delete and empty
 *   markers, and it can't read audio (no SELECT on the ciphertext column).
 * - delete() is a real DELETE: the row and its ciphertext are gone, nothing is kept.
 * - Nothing is logged. Errors carry fixed messages and SQLSTATE codes only (a driver error
 *   message would quote parameters: the key and the ciphertext, L-044).
 */

/** 5 MB per object (plaintext) unless configured. */
export const POSTGRES_STORAGE_DEFAULT_MAX_OBJECT_BYTES = 5 * 1024 * 1024;
/** 100 MB of durable files per clinic (plaintext) unless configured. */
export const POSTGRES_STORAGE_DEFAULT_MAX_CLINIC_BYTES = 100 * 1024 * 1024;
/**
 * 128 MB of raw audio in flight per clinic (plaintext) unless configured: five doctors each with
 * a full 60-minute session (16 MB cap below) plus headroom. Audio lives ≤ 5 min after Finish.
 */
export const POSTGRES_STORAGE_DEFAULT_MAX_CLINIC_AUDIO_BYTES = 128 * 1024 * 1024;
/**
 * Per-prefix object caps; the longest matching prefix wins over maxObjectBytes. T-020 keeps one
 * audio bundle per session: Opus ~24 kbps × MAX_SESSION_MS 60 min ≈ 10.8 MB, so 16 MB leaves
 * room for container overhead and bitrate spikes.
 */
export const POSTGRES_STORAGE_DEFAULT_PREFIX_MAX_OBJECT_BYTES: Readonly<Record<string, number>> = {
  'scribe-audio/': 16 * 1024 * 1024,
};
/** The DB's hard ceiling per object (patient 0010 CHECK); the per-object cap can't exceed it. */
export const POSTGRES_STORAGE_HARD_MAX_OBJECT_BYTES = 25 * 1024 * 1024;

/** Largest body the sweeper may write (its markers are empty). */
export const POSTGRES_SWEEPER_MAX_OBJECT_BYTES = 1024;
const SWEEPER_LIST_PREFIX =
  /^(?:scribe-audio\/.*|clinics\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/audio\/.*)$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Raw consultation audio: `scribe-audio/<clinic>/…` (T-020) or `clinics/<clinic>/audio/…`.
 * Kept in storage_transient, never backed up. Mirrors app.storage_key_is_transient (patient 0010).
 */
export function isTransientKey(key: string): boolean {
  const [root, , third] = key.split('/');
  return root === 'scribe-audio' || (root === 'clinics' && third === 'audio');
}

/** The clinic id of a `<root>/<clinicId>/<rest>` key, or null. Expects a key that passed assertValidKey. */
function clinicOfKey(key: string): string | null {
  const parts = key.split('/');
  const id = parts[1];
  return parts.length >= 3 && id !== undefined && LOWER_UUID.test(id) ? id : null;
}
const CONTENT_TYPE = /^[^\p{Cc}]{1,255}$/u;

export interface PostgresStorageOptions {
  /** The clinic this adapter serves. Every key must be `<root>/<clinicId>/<rest>`. */
  clinicId: string;
  /**
   * Runs fn in ONE transaction scoped to `clinicId` on the clinic's patient DB, e.g.
   * `(fn) => router.withClinic({ userId, clinicId }, fn)` or `withClinic(db, ctx, fn)`.
   */
  run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  /** CLINIC_DB_ENCRYPTION_KEY (base64, 32 bytes), or a key from deriveStorageKey(). */
  encryptionKey: string | StorageKey | Promise<StorageKey>;
  /** Largest object in bytes (plaintext). Default 5 MB, at most 25 MB. */
  maxObjectBytes?: number;
  /**
   * Caps for keys under a prefix, overriding maxObjectBytes (longest prefix wins; each at most
   * 25 MB). Default POSTGRES_STORAGE_DEFAULT_PREFIX_MAX_OBJECT_BYTES (`scribe-audio/` 16 MB).
   */
  prefixMaxObjectBytes?: Readonly<Record<string, number>>;
  /** Largest total of durable files per clinic in bytes (plaintext). Default 100 MB. */
  maxClinicBytes?: number;
  /** Largest total of raw audio per clinic in bytes (plaintext). Default 128 MB. */
  maxClinicAudioBytes?: number;
}

export type StorageLimitCode = 'object_too_large' | 'clinic_quota_exceeded';

/** A put refused by the size caps. Nothing was written. */
export class StorageLimitError extends Error {
  override readonly name = 'StorageLimitError';
  constructor(
    readonly code: StorageLimitCode,
    message: string,
  ) {
    super(message);
  }
}

/** A database failure, with its SQLSTATE (e.g. 42501 = refused by RLS). Fixed message. */
export class PostgresStorageError extends Error {
  override readonly name = 'PostgresStorageError';
  constructor(
    message: string,
    readonly sqlState: string | undefined,
  ) {
    super(message);
  }
}

type Table = 'storage_objects' | 'storage_transient';
const TABLES: readonly Table[] = ['storage_objects', 'storage_transient'];

function sqlStateOf(err: unknown): string | undefined {
  for (let e: unknown = err, depth = 0; e && depth < 4; depth += 1) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

function checkLimit(name: string, value: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${name} must be an integer between 0 and ${max}`);
  }
  return value;
}

export function createPostgresStorage(options: PostgresStorageOptions): ObjectStorage {
  if (!UUID.test(options.clinicId)) throw new TypeError('clinicId must be a uuid');
  const clinicId = options.clinicId.toLowerCase();
  const maxObject = checkLimit(
    'maxObjectBytes',
    options.maxObjectBytes ?? POSTGRES_STORAGE_DEFAULT_MAX_OBJECT_BYTES,
    POSTGRES_STORAGE_HARD_MAX_OBJECT_BYTES,
  );
  const maxClinic = checkLimit(
    'maxClinicBytes',
    options.maxClinicBytes ?? POSTGRES_STORAGE_DEFAULT_MAX_CLINIC_BYTES,
    Number.MAX_SAFE_INTEGER,
  );
  const maxClinicAudio = checkLimit(
    'maxClinicAudioBytes',
    options.maxClinicAudioBytes ?? POSTGRES_STORAGE_DEFAULT_MAX_CLINIC_AUDIO_BYTES,
    Number.MAX_SAFE_INTEGER,
  );
  const prefixCaps = Object.entries(
    options.prefixMaxObjectBytes ?? POSTGRES_STORAGE_DEFAULT_PREFIX_MAX_OBJECT_BYTES,
  )
    .map(([p, v]): [string, number] => {
      assertValidPrefix(p);
      if (p === '') throw new RangeError('prefixMaxObjectBytes keys must not be empty');
      return [
        p,
        checkLimit(`prefixMaxObjectBytes[${p}]`, v, POSTGRES_STORAGE_HARD_MAX_OBJECT_BYTES),
      ];
    })
    .sort((a, b) => b[0].length - a[0].length);
  const objectCapFor = (key: string): number =>
    prefixCaps.find(([p]) => key.startsWith(p))?.[1] ?? maxObject;
  let keyP: Promise<StorageKey> | undefined;
  const storageKey = (): Promise<StorageKey> => {
    if (!keyP) {
      const k = options.encryptionKey;
      keyP = typeof k === 'string' ? deriveStorageKey(k) : Promise.resolve(k);
      // Don't cache a failure (e.g. a key that is fixed later in config).
      keyP.catch(() => {
        keyP = undefined;
      });
    }
    return keyP;
  };

  /** Validates the key and picks its table. Throws StorageKeyError before any I/O. */
  function tableFor(key: string): Table {
    assertValidKey(key);
    if (clinicOfKey(key) !== clinicId) {
      throw new StorageKeyError('storage key must be <root>/<clinicId>/… for this clinic');
    }
    return isTransientKey(key) ? 'storage_transient' : 'storage_objects';
  }

  /** Runs DB work, turning driver errors into PostgresStorageError (no params, no cause). */
  async function db<T>(what: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await options.run(fn);
    } catch (err) {
      if (err instanceof StorageLimitError || err instanceof StorageKeyError) throw err;
      const code = sqlStateOf(err);
      throw new PostgresStorageError(
        code === '42501'
          ? `object storage ${what} refused by row-level security (clinic not in scope)`
          : `object storage ${what} failed`,
        code,
      );
    }
  }

  const t = (table: Table): SQL =>
    sql.raw(table === 'storage_transient' ? 'public.storage_transient' : 'public.storage_objects');

  return {
    kind: 'postgres',

    async put(key: string, body: Uint8Array | string, opts: PutOptions = {}): Promise<ObjectMeta> {
      const table = tableFor(key);
      const contentType = opts.contentType ?? DEFAULT_CONTENT_TYPE;
      if (!CONTENT_TYPE.test(contentType)) {
        throw new TypeError('contentType must be 1-255 characters with no control characters');
      }
      const bytes = toBytes(body);
      const cap = objectCapFor(key);
      if (bytes.byteLength > cap) {
        throw new StorageLimitError(
          'object_too_large',
          `object is larger than the ${cap}-byte limit`,
        );
      }
      const blob = bytesToBase64(await encryptObject(await storageKey(), key, contentType, bytes));
      const size = bytes.byteLength;
      await db('put', async (tx) => {
        // Serialise puts per clinic so two concurrent uploads can't both slip under the quota.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`clinic-os/storage/${clinicId}`}, 0))`,
        );
        // Durable files and raw audio have separate quotas (audio is short-lived).
        const quota = table === 'storage_transient' ? maxClinicAudio : maxClinic;
        const [row] = await tx.execute<{ used: string }>(sql`
          SELECT coalesce(sum(size), 0)::text AS used FROM ${t(table)}
           WHERE clinic_id = ${clinicId} AND key <> ${key}`);
        if (Number(row?.used ?? 0) + size > quota) {
          throw new StorageLimitError(
            'clinic_quota_exceeded',
            `clinic ${table === 'storage_transient' ? 'audio' : 'file'} storage would exceed its ${quota}-byte quota`,
          );
        }
        await tx.execute(sql`
          INSERT INTO ${t(table)} (clinic_id, key, content_type, size, ciphertext)
          VALUES (${clinicId}, ${key}, ${contentType}, ${size}, decode(${blob}, 'base64'))
          ON CONFLICT (clinic_id, key) DO UPDATE
            SET content_type = EXCLUDED.content_type, size = EXCLUDED.size,
                ciphertext = EXCLUDED.ciphertext, updated_at = now()`);
      });
      return { key, size, contentType };
    },

    async get(key: string) {
      const table = tableFor(key);
      const rows = await db('get', (tx) =>
        tx.execute<{ content_type: string; size: number; b64: string }>(sql`
          SELECT content_type, size, encode(ciphertext, 'base64') AS b64
            FROM ${t(table)} WHERE clinic_id = ${clinicId} AND key = ${key}`),
      );
      const row = rows[0];
      if (!row) return null;
      // encode(…, 'base64') wraps lines every 76 characters; atob() wants them gone.
      const blob = base64ToBytes(row.b64.replace(/\s+/g, ''));
      const body = await decryptObject(await storageKey(), key, row.content_type, blob);
      return { key, size: body.byteLength, contentType: row.content_type, body };
    },

    async head(key: string) {
      const table = tableFor(key);
      const rows = await db('head', (tx) =>
        tx.execute<{ content_type: string; size: number }>(sql`
          SELECT content_type, size FROM ${t(table)}
           WHERE clinic_id = ${clinicId} AND key = ${key}`),
      );
      const row = rows[0];
      return row ? { key, size: Number(row.size), contentType: row.content_type } : null;
    },

    async delete(key: string) {
      const table = tableFor(key);
      await db('delete', (tx) =>
        tx.execute(sql`DELETE FROM ${t(table)} WHERE clinic_id = ${clinicId} AND key = ${key}`),
      );
    },

    async list(listPrefix: string) {
      assertValidPrefix(listPrefix);
      const rows = await db('list', (tx) =>
        tx.execute<{ key: string }>(sql`
          SELECT key FROM (
            ${sql.join(
              TABLES.map(
                (tb) =>
                  sql`SELECT key FROM ${t(tb)} WHERE clinic_id = ${clinicId} AND starts_with(key, ${listPrefix})`,
              ),
              sql` UNION ALL `,
            )}
          ) AS k ORDER BY key COLLATE "C"`),
      );
      return rows.map((r) => r.key);
    },
  };
}

/**
 * The PDF behind a patient's link, for a caller without a clinic session. The database returns only
 * the file of that link (patient 0029). Check the PIN first.
 */
export async function readSharedRxPdf(
  db: Pick<Tx, 'execute'>,
  tokenHash: string,
  encryptionKey: string,
): Promise<Uint8Array | null> {
  const [row] = await db.execute<{ key: string; content_type: string; b64: string }>(
    sql`SELECT * FROM app.read_shared_rx_pdf(${tokenHash})`,
  );
  if (!row) return null;
  const blob = base64ToBytes(row.b64.replace(/\s+/g, ''));
  return decryptObject(await deriveStorageKey(encryptionKey), row.key, row.content_type, blob);
}

export interface PostgresAudioSweeperOptions {
  /**
   * Runs fn in one transaction on a connection that logs in as clinic_storage_sweeper (one per
   * patient DB: the shared one and each BYO one), e.g. `(fn) => sweeperDb.transaction(fn)`.
   */
  run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  /** CLINIC_DB_ENCRYPTION_KEY (base64, 32 bytes), or a key from deriveStorageKey(). */
  encryptionKey: string | StorageKey | Promise<StorageKey>;
}

/**
 * The ObjectStorage the 5-minute audio sweeper uses on a patient DB (T-020 runSweep over
 * `scribe-audio/`). Raw-audio keys only (isTransientKey), every clinic. list/head/delete work;
 * put only writes small markers (≤ 1 KiB, encrypted like everything else); get always throws,
 * because the sweeper's role has no SELECT on the ciphertext column. delete is a real DELETE.
 */
export function createPostgresAudioSweeper(options: PostgresAudioSweeperOptions): ObjectStorage {
  let keyP: Promise<StorageKey> | undefined;
  const storageKey = (): Promise<StorageKey> => {
    if (!keyP) {
      const k = options.encryptionKey;
      keyP = typeof k === 'string' ? deriveStorageKey(k) : Promise.resolve(k);
      keyP.catch(() => {
        keyP = undefined;
      });
    }
    return keyP;
  };

  function audioKey(key: string): string {
    assertValidKey(key);
    const clinicId = clinicOfKey(key);
    if (!clinicId || !isTransientKey(key)) {
      throw new StorageKeyError(
        'the audio sweeper only handles raw-audio keys (<root>/<clinicId>/…)',
      );
    }
    return clinicId;
  }

  async function db<T>(what: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await options.run(fn);
    } catch (err) {
      if (err instanceof StorageLimitError || err instanceof StorageKeyError) throw err;
      throw new PostgresStorageError(`audio sweeper ${what} failed`, sqlStateOf(err));
    }
  }

  return {
    kind: 'postgres-audio-sweeper',

    async put(key: string, body: Uint8Array | string, opts: PutOptions = {}): Promise<ObjectMeta> {
      const clinicId = audioKey(key);
      const contentType = opts.contentType ?? DEFAULT_CONTENT_TYPE;
      if (!CONTENT_TYPE.test(contentType)) {
        throw new TypeError('contentType must be 1-255 characters with no control characters');
      }
      const bytes = toBytes(body);
      if (bytes.byteLength > POSTGRES_SWEEPER_MAX_OBJECT_BYTES) {
        throw new StorageLimitError('object_too_large', 'the audio sweeper only writes markers');
      }
      const blob = bytesToBase64(await encryptObject(await storageKey(), key, contentType, bytes));
      // Overwrite as DELETE + INSERT in one transaction: the role may not UPDATE (or read) a
      // ciphertext in place.
      await db('put', async (tx) => {
        await tx.execute(
          sql`DELETE FROM public.storage_transient WHERE clinic_id = ${clinicId} AND key = ${key}`,
        );
        await tx.execute(sql`
          INSERT INTO public.storage_transient (clinic_id, key, content_type, size, ciphertext)
          VALUES (${clinicId}, ${key}, ${contentType}, ${bytes.byteLength}, decode(${blob}, 'base64'))`);
      });
      return { key, size: bytes.byteLength, contentType };
    },

    get: (): Promise<never> =>
      Promise.reject(
        new PostgresStorageError('the audio sweeper cannot read object bodies', undefined),
      ),

    async head(key: string) {
      const clinicId = audioKey(key);
      const rows = await db('head', (tx) =>
        tx.execute<{ content_type: string; size: number }>(sql`
          SELECT content_type, size FROM public.storage_transient
           WHERE clinic_id = ${clinicId} AND key = ${key}`),
      );
      const row = rows[0];
      return row ? { key, size: Number(row.size), contentType: row.content_type } : null;
    },

    async delete(key: string) {
      const clinicId = audioKey(key);
      await db('delete', (tx) =>
        tx.execute(
          sql`DELETE FROM public.storage_transient WHERE clinic_id = ${clinicId} AND key = ${key}`,
        ),
      );
    },

    async list(listPrefix: string) {
      assertValidPrefix(listPrefix);
      // Narrow scope: only under a raw-audio root (`scribe-audio/…`, or one clinic's
      // `clinics/<id>/audio/…`). '' or `clinics/` would ask for more than the wipe needs.
      if (!SWEEPER_LIST_PREFIX.test(listPrefix)) {
        throw new StorageKeyError(
          'the audio sweeper only lists under scribe-audio/ or clinics/<id>/audio/',
        );
      }
      const rows = await db('list', (tx) =>
        tx.execute<{ key: string }>(sql`
          SELECT key FROM public.storage_transient
           WHERE starts_with(key, ${listPrefix}) ORDER BY key COLLATE "C"`),
      );
      return rows.map((r) => r.key);
    },
  };
}
