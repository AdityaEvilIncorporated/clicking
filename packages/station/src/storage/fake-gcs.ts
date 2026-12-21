import type { FetchLike } from './gcs-auth';

/**
 * Test double for the slice of the GCS JSON API that gcs.ts uses (not exported from the
 * package). Records every request so tests can assert auth headers and URLs.
 */
export interface FakeGcs {
  fetch: FetchLike;
  requests: { method: string; url: string; auth: string | null }[];
  objects: Map<string, { body: Uint8Array; contentType: string }>;
  location: string;
  failNext?: number;
  pageSize: number;
}

export function createFakeGcs(bucket: string, token = 'test-token'): FakeGcs {
  const fake: FakeGcs = {
    requests: [],
    objects: new Map(),
    location: 'ASIA-SOUTH1',
    pageSize: 1000,
    fetch: async (input, init = {}) => {
      const url = new URL(input);
      const method = init.method ?? 'GET';
      const headers = new Headers(init.headers);
      fake.requests.push({ method, url: input, auth: headers.get('authorization') });
      if (headers.get('authorization') !== `Bearer ${token}`) {
        return new Response('{"error":"unauthenticated"}', { status: 401 });
      }
      if (fake.failNext) {
        const status = fake.failNext;
        delete fake.failNext;
        return new Response('{"error":"boom"}', { status });
      }
      const json = (v: unknown, status = 200): Response => Response.json(v, { status });
      const bucketPath = `/storage/v1/b/${bucket}`;
      const p = url.pathname;
      if (method === 'POST' && p === `/upload${bucketPath}/o`) {
        const name = url.searchParams.get('name') ?? '';
        const body = new Uint8Array(await new Response(init.body).arrayBuffer());
        const contentType = headers.get('content-type') ?? 'application/octet-stream';
        fake.objects.set(name, { body, contentType });
        return json({ name, size: String(body.byteLength), contentType });
      }
      if (method === 'GET' && p === bucketPath) return json({ location: fake.location });
      if (method === 'GET' && p === `${bucketPath}/o`) {
        const prefix = url.searchParams.get('prefix') ?? '';
        const names = [...fake.objects.keys()].filter((n) => n.startsWith(prefix)).sort();
        const start = Number(url.searchParams.get('pageToken') ?? 0);
        const page = names.slice(start, start + fake.pageSize);
        const next =
          start + fake.pageSize < names.length ? String(start + fake.pageSize) : undefined;
        return json({
          ...(page.length ? { items: page.map((name) => ({ name })) } : {}),
          ...(next ? { nextPageToken: next } : {}),
        });
      }
      const objPrefix = `${bucketPath}/o/`;
      if (p.startsWith(objPrefix)) {
        const name = decodeURIComponent(p.slice(objPrefix.length));
        const obj = fake.objects.get(name);
        if (method === 'DELETE') {
          if (!obj) return json({ error: 'not found' }, 404);
          fake.objects.delete(name);
          return new Response(null, { status: 204 });
        }
        if (!obj) return json({ error: 'not found' }, 404);
        if (url.searchParams.get('alt') === 'media') {
          return new Response(obj.body.slice(), { headers: { 'content-type': obj.contentType } });
        }
        return json({ name, size: String(obj.body.byteLength), contentType: obj.contentType });
      }
      return json({ error: `unhandled ${method} ${p}` }, 400);
    },
  };
  return fake;
}
