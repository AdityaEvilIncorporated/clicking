import { describe, expect, it } from 'vitest';
import { createFakeGcs } from './fake-gcs';
import {
  assertValidKey,
  createGcsStorage,
  createMemoryStorage,
  GcsError,
  StorageKeyError,
  type ObjectStorage,
} from './index';

const staticToken = { getToken: () => Promise.resolve('test-token') };
const CLINIC = 'clinics/00000000-0000-4000-8000-000000000001';

const adapters: [string, () => ObjectStorage][] = [
  ['memory', () => createMemoryStorage()],
  [
    'gcs (fake JSON API)',
    () =>
      createGcsStorage({
        bucket: 'test-bucket',
        tokens: staticToken,
        fetch: createFakeGcs('test-bucket').fetch,
      }),
  ],
];

describe.each(adapters)('ObjectStorage contract: %s', (_name, make) => {
  it('put → head → get round-trips bytes and content type', async () => {
    const s = make();
    const bytes = new Uint8Array([0, 1, 2, 250, 255]);
    const meta = await s.put(`${CLINIC}/audio/a.webm`, bytes, { contentType: 'audio/webm' });
    expect(meta).toEqual({ key: `${CLINIC}/audio/a.webm`, size: 5, contentType: 'audio/webm' });
    expect(await s.head(`${CLINIC}/audio/a.webm`)).toEqual(meta);
    const got = await s.get(`${CLINIC}/audio/a.webm`);
    expect(got?.contentType).toBe('audio/webm');
    expect([...(got?.body ?? [])]).toEqual([0, 1, 2, 250, 255]);
  });

  it('strings are stored as UTF-8 with a default content type', async () => {
    const s = make();
    await s.put(`${CLINIC}/notes/n.txt`, 'नमस्ते test');
    const got = await s.get(`${CLINIC}/notes/n.txt`);
    expect(new TextDecoder().decode(got?.body)).toBe('नमस्ते test');
    expect(got?.contentType).toBe('application/octet-stream');
  });

  it('put overwrites, and mutating the input afterwards does not change the object', async () => {
    const s = make();
    const buf = new Uint8Array([1, 1, 1]);
    await s.put(`${CLINIC}/x.bin`, buf);
    buf[0] = 9;
    expect([...((await s.get(`${CLINIC}/x.bin`))?.body ?? [])]).toEqual([1, 1, 1]);
    await s.put(`${CLINIC}/x.bin`, new Uint8Array([2]));
    expect((await s.head(`${CLINIC}/x.bin`))?.size).toBe(1);
  });

  it('missing objects: get/head return null and delete is idempotent', async () => {
    const s = make();
    expect(await s.get(`${CLINIC}/nope`)).toBeNull();
    expect(await s.head(`${CLINIC}/nope`)).toBeNull();
    await expect(s.delete(`${CLINIC}/nope`)).resolves.toBeUndefined();
  });

  it('delete removes the object (raw-audio wipe path)', async () => {
    const s = make();
    await s.put(`${CLINIC}/audio/b.webm`, 'x');
    await s.delete(`${CLINIC}/audio/b.webm`);
    expect(await s.get(`${CLINIC}/audio/b.webm`)).toBeNull();
  });

  it('list returns sorted keys under a prefix only', async () => {
    const s = make();
    await s.put(`${CLINIC}/audio/2.webm`, 'b');
    await s.put(`${CLINIC}/audio/1.webm`, 'a');
    await s.put(`${CLINIC}/rx/1.pdf`, 'c');
    expect(await s.list(`${CLINIC}/audio/`)).toEqual([
      `${CLINIC}/audio/1.webm`,
      `${CLINIC}/audio/2.webm`,
    ]);
    expect(await s.list('')).toHaveLength(3);
  });

  it('rejects unsafe keys before any I/O', async () => {
    const s = make();
    for (const bad of ['', '/abs', 'a/../b', 'a//b', 'a/./b', 'sp ace', 'a?b', 'x'.repeat(1025)]) {
      await expect(s.put(bad, 'x')).rejects.toBeInstanceOf(StorageKeyError);
    }
    await expect(s.list('../')).rejects.toBeInstanceOf(StorageKeyError);
  });
});

describe('assertValidKey', () => {
  it('accepts clinic-scoped uuid paths', () => {
    expect(() => assertValidKey(`${CLINIC}/audio/0f0e.webm`)).not.toThrow();
  });
});

describe('GCS adapter specifics', () => {
  it('sends the bearer token on every call and URL-encodes object names', async () => {
    const fake = createFakeGcs('test-bucket');
    const s = createGcsStorage({ bucket: 'test-bucket', tokens: staticToken, fetch: fake.fetch });
    await s.put(`${CLINIC}/a b`.replace(' ', '_'), 'x');
    await s.get(`${CLINIC}/a_b`);
    expect(fake.requests.every((r) => r.auth === 'Bearer test-token')).toBe(true);
    expect(fake.requests.some((r) => r.url.includes(encodeURIComponent(`${CLINIC}/a_b`)))).toBe(
      true,
    );
    expect(fake.requests.every((r) => r.url.startsWith('https://storage.googleapis.com/'))).toBe(
      true,
    );
  });

  it('checks the bucket is in asia-south1 once, before the first operation', async () => {
    const fake = createFakeGcs('test-bucket');
    const s = createGcsStorage({ bucket: 'test-bucket', tokens: staticToken, fetch: fake.fetch });
    await s.put(`${CLINIC}/1`, 'x');
    await s.put(`${CLINIC}/2`, 'x');
    const lookups = fake.requests.filter((r) => r.url.includes('?fields=location'));
    expect(lookups).toHaveLength(1);
    expect(fake.requests[0]?.url).toContain('?fields=location');
  });

  it('refuses to touch a bucket outside asia-south1 (D-019)', async () => {
    const fake = createFakeGcs('test-bucket');
    fake.location = 'US';
    const s = createGcsStorage({ bucket: 'test-bucket', tokens: staticToken, fetch: fake.fetch });
    await expect(s.put(`${CLINIC}/1`, 'x')).rejects.toThrow(/not ASIA-SOUTH1/);
    expect(fake.objects.size).toBe(0);
    // Retries the check (no cached failure) once the bucket is fixed.
    fake.location = 'asia-south1';
    await expect(s.put(`${CLINIC}/1`, 'x')).resolves.toMatchObject({ size: 1 });
  });

  it('surfaces HTTP errors as GcsError with the status, without echoing the body', async () => {
    const fake = createFakeGcs('test-bucket');
    const s = createGcsStorage({
      bucket: 'test-bucket',
      tokens: staticToken,
      fetch: fake.fetch,
      requiredLocation: null,
    });
    fake.failNext = 503;
    const err = await s.put(`${CLINIC}/1`, 'x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GcsError);
    expect((err as GcsError).status).toBe(503);
    expect((err as GcsError).message).not.toContain('boom');
  });

  it('lists across pages', async () => {
    const fake = createFakeGcs('test-bucket');
    fake.pageSize = 2;
    const s = createGcsStorage({ bucket: 'test-bucket', tokens: staticToken, fetch: fake.fetch });
    for (const n of [1, 2, 3, 4, 5]) await s.put(`${CLINIC}/p/${n}`, 'x');
    expect(await s.list(`${CLINIC}/p/`)).toHaveLength(5);
  });
});
