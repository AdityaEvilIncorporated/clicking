import {
  assertValidKey,
  assertValidPrefix,
  DEFAULT_CONTENT_TYPE,
  toBytes,
  type ObjectMeta,
  type ObjectStorage,
  type PutOptions,
  type StoredObject,
} from './types';

/** Runs fn and turns a throw into a rejected promise, like the network adapters. */
function settle<T>(fn: () => T): Promise<T> {
  try {
    return Promise.resolve(fn());
  } catch (err) {
    return Promise.reject(err instanceof Error ? err : new Error(String(err)));
  }
}

/** In-memory ObjectStorage for tests and local dev. Copies bytes in and out. */
export function createMemoryStorage(): ObjectStorage {
  const objects = new Map<string, StoredObject>();
  const meta = (o: StoredObject): ObjectMeta => ({
    key: o.key,
    size: o.size,
    contentType: o.contentType,
  });
  return {
    kind: 'memory',
    put: (key: string, body: Uint8Array | string, options: PutOptions = {}) =>
      settle(() => {
        assertValidKey(key);
        const bytes = toBytes(body);
        const obj: StoredObject = {
          key,
          body: bytes,
          size: bytes.byteLength,
          contentType: options.contentType ?? DEFAULT_CONTENT_TYPE,
        };
        objects.set(key, obj);
        return meta(obj);
      }),
    get: (key: string) =>
      settle(() => {
        assertValidKey(key);
        const o = objects.get(key);
        return o ? { ...meta(o), body: o.body.slice() } : null;
      }),
    head: (key: string) =>
      settle(() => {
        assertValidKey(key);
        const o = objects.get(key);
        return o ? meta(o) : null;
      }),
    delete: (key: string) =>
      settle(() => {
        assertValidKey(key);
        objects.delete(key);
      }),
    list: (prefix: string) =>
      settle(() => {
        assertValidPrefix(prefix);
        return [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      }),
  };
}
