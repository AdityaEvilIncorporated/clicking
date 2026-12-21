import { describe, expect, it } from 'vitest';
import { runStorageContract } from './contract';
import { createFakeGcs } from './fake-gcs';
import {
  assertValidKey,
  createGcsStorage,
  createMemoryStorage,
  GcsError,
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
  runStorageContract(() => ({ storage: make(), prefix: CLINIC }));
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
