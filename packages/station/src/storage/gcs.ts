import type { AccessTokenProvider, FetchLike } from './gcs-auth';
import { parseServiceAccountKey, serviceAccountTokenProvider } from './gcs-auth';
import {
  assertValidKey,
  assertValidPrefix,
  DEFAULT_CONTENT_TYPE,
  toBytes,
  type ObjectMeta,
  type ObjectStorage,
  type PutOptions,
} from './types';

/*
 * Google Cloud Storage adapter over the JSON API with fetch (no SDK). Works on Workers and Node.
 * Residency (D-019): before the first operation it reads the bucket's location and refuses to
 * work unless it is the required region (asia-south1 by default).
 */

export const GCS_REQUIRED_LOCATION = 'ASIA-SOUTH1';

export interface GcsStorageOptions {
  bucket: string;
  tokens: AccessTokenProvider;
  fetch?: FetchLike;
  /** Defaults to https://storage.googleapis.com. */
  endpoint?: string;
  /** Bucket location that must match (case-insensitive). `null` skips the check (tests only). */
  requiredLocation?: string | null;
}

export class GcsError extends Error {
  override name = 'GcsError';
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

interface GcsObjectResource {
  name: string;
  size?: string;
  contentType?: string;
}

export function createGcsStorage(options: GcsStorageOptions): ObjectStorage {
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const endpoint = (options.endpoint ?? 'https://storage.googleapis.com').replace(/\/+$/, '');
  const bucket = encodeURIComponent(options.bucket);
  const required =
    options.requiredLocation === undefined ? GCS_REQUIRED_LOCATION : options.requiredLocation;
  const objectUrl = (key: string): string =>
    `${endpoint}/storage/v1/b/${bucket}/o/${encodeURIComponent(key)}`;
  let locationOk: Promise<void> | undefined;

  async function call(url: string, init: RequestInit = {}): Promise<Response> {
    const token = await options.tokens.getToken();
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${token}`);
    return doFetch(url, { ...init, headers });
  }

  async function fail(op: string, res: Response): Promise<never> {
    // Drain the body; don't echo it (could carry object names).
    await res.body?.cancel();
    throw new GcsError(`GCS ${op} failed: HTTP ${res.status}`, res.status);
  }

  function ensureLocation(): Promise<void> {
    if (required === null) return Promise.resolve();
    locationOk ??= (async () => {
      const res = await call(`${endpoint}/storage/v1/b/${bucket}?fields=location`);
      if (!res.ok) await fail('bucket lookup', res);
      const { location } = (await res.json()) as { location?: string };
      if ((location ?? '').toUpperCase() !== required.toUpperCase()) {
        throw new GcsError(
          `GCS bucket location ${location ?? 'unknown'} is not ${required} (data residency, D-019)`,
          0,
        );
      }
    })().catch((err: unknown) => {
      locationOk = undefined;
      throw err;
    });
    return locationOk;
  }

  const toMeta = (o: GcsObjectResource): ObjectMeta => ({
    key: o.name,
    size: Number(o.size ?? 0),
    contentType: o.contentType ?? DEFAULT_CONTENT_TYPE,
  });

  return {
    kind: 'gcs',

    async put(key: string, body: Uint8Array | string, putOptions: PutOptions = {}) {
      assertValidKey(key);
      await ensureLocation();
      const contentType = putOptions.contentType ?? DEFAULT_CONTENT_TYPE;
      const url = `${endpoint}/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(key)}`;
      const res = await call(url, {
        method: 'POST',
        headers: { 'content-type': contentType },
        body: toBytes(body),
      });
      if (!res.ok) await fail('upload', res);
      return toMeta((await res.json()) as GcsObjectResource);
    },

    async get(key: string) {
      assertValidKey(key);
      await ensureLocation();
      const res = await call(`${objectUrl(key)}?alt=media`);
      if (res.status === 404) {
        await res.body?.cancel();
        return null;
      }
      if (!res.ok) await fail('download', res);
      const bytes = new Uint8Array(await res.arrayBuffer());
      return {
        key,
        body: bytes,
        size: bytes.byteLength,
        contentType: res.headers.get('content-type') ?? DEFAULT_CONTENT_TYPE,
      };
    },

    async head(key: string) {
      assertValidKey(key);
      await ensureLocation();
      const res = await call(`${objectUrl(key)}?fields=name,size,contentType`);
      if (res.status === 404) {
        await res.body?.cancel();
        return null;
      }
      if (!res.ok) await fail('metadata', res);
      return toMeta((await res.json()) as GcsObjectResource);
    },

    async delete(key: string) {
      assertValidKey(key);
      await ensureLocation();
      const res = await call(objectUrl(key), { method: 'DELETE' });
      if (res.status === 404 || res.ok) {
        await res.body?.cancel();
        return;
      }
      await fail('delete', res);
    },

    async list(prefix: string) {
      assertValidPrefix(prefix);
      await ensureLocation();
      const keys: string[] = [];
      let pageToken: string | undefined;
      do {
        const q = new URLSearchParams({ prefix, fields: 'items(name),nextPageToken' });
        if (pageToken) q.set('pageToken', pageToken);
        const res = await call(`${endpoint}/storage/v1/b/${bucket}/o?${q.toString()}`);
        if (!res.ok) await fail('list', res);
        const page = (await res.json()) as { items?: { name: string }[]; nextPageToken?: string };
        for (const item of page.items ?? []) keys.push(item.name);
        pageToken = page.nextPageToken;
      } while (pageToken);
      return keys.sort();
    },
  };
}

/** Env names as in .env.example. */
export interface GcsEnv {
  GCP_SA_KEY_JSON?: string;
  GCS_BUCKET?: string;
}

/** Builds the GCS adapter from Worker secrets; throws if they are missing. */
export function createGcsStorageFromEnv(env: GcsEnv, fetchImpl?: FetchLike): ObjectStorage {
  if (!env.GCP_SA_KEY_JSON || !env.GCS_BUCKET) {
    throw new Error('GCP_SA_KEY_JSON and GCS_BUCKET must be set for GCS storage');
  }
  const key = parseServiceAccountKey(env.GCP_SA_KEY_JSON);
  return createGcsStorage({
    bucket: env.GCS_BUCKET,
    tokens: serviceAccountTokenProvider(key, fetchImpl ? { fetch: fetchImpl } : {}),
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
}
