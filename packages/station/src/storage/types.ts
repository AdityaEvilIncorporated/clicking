/**
 * Object storage port (T-015, AGENTS A1.4). Station code and docks depend on this interface
 * only; vendor details live in one adapter each (`gcs.ts`, `memory.ts`). Keys are opaque,
 * clinic-scoped paths such as `clinics/<uuid>/audio/<uuid>.webm`, never names or phone numbers
 * (no PII in object names).
 */
export interface ObjectMeta {
  key: string;
  size: number;
  contentType: string;
}

export interface StoredObject extends ObjectMeta {
  body: Uint8Array;
}

export interface PutOptions {
  /** Defaults to application/octet-stream. */
  contentType?: string;
}

export interface ObjectStorage {
  /** Which backend this is, for STATUS/health output (`gcs`, `memory`). */
  readonly kind: string;
  /** Creates or overwrites the object. */
  put(key: string, body: Uint8Array | string, options?: PutOptions): Promise<ObjectMeta>;
  /** The object, or null if it does not exist. */
  get(key: string): Promise<StoredObject | null>;
  /** Metadata only, or null if it does not exist. */
  head(key: string): Promise<ObjectMeta | null>;
  /** Deletes the object. Deleting a missing object is not an error (audio wipe is retried). */
  delete(key: string): Promise<void>;
  /** Keys under a prefix, sorted. */
  list(prefix: string): Promise<string[]>;
}

export class StorageKeyError extends TypeError {
  override name = 'StorageKeyError';
}

const MAX_KEY_BYTES = 1024;
const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._\-/]*$/;

/**
 * Keys are relative, slash-separated, ASCII-safe paths: no leading slash, no `.`/`..` or empty
 * segments, at most 1024 bytes (GCS limit). Throws StorageKeyError otherwise.
 */
export function assertValidKey(key: string): void {
  if (key.length === 0 || new TextEncoder().encode(key).length > MAX_KEY_BYTES) {
    throw new StorageKeyError('storage key must be 1-1024 bytes');
  }
  if (!SAFE_KEY.test(key)) {
    throw new StorageKeyError('storage key has unsupported characters');
  }
  if (key.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new StorageKeyError('storage key has an empty or relative segment');
  }
}

/** Prefixes follow the key rules but may be empty (list everything) or end with `/`. */
export function assertValidPrefix(prefix: string): void {
  if (prefix === '') return;
  assertValidKey(prefix.endsWith('/') ? prefix.slice(0, -1) : prefix);
}

/** Always a fresh copy, so callers can't mutate stored bytes afterwards. */
export function toBytes(body: Uint8Array | string): Uint8Array<ArrayBuffer> {
  return typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
}

export const DEFAULT_CONTENT_TYPE = 'application/octet-stream';
