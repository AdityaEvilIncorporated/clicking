import { describe, expect, it } from 'vitest';
import {
  createMemoryRedis,
  createUpstashRedis,
  createUpstashRedisFromEnv,
  RedisError,
  type RedisClient,
} from './index';

/** Fake Upstash REST endpoint backed by the memory client, so the HTTP encoding is exercised. */
function fakeUpstash(token = 'test-token') {
  const backing = createMemoryRedis();
  const seen: { auth: string | null; body: unknown }[] = [];
  const fetchImpl = async (_url: string, init?: RequestInit): Promise<Response> => {
    const auth = new Headers(init?.headers).get('authorization');
    const body = JSON.parse(String(init?.body)) as string[];
    seen.push({ auth, body });
    if (auth !== `Bearer ${token}`)
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    try {
      return Response.json({ result: await backing.command(body) });
    } catch (err) {
      return Response.json({ error: (err as Error).message }, { status: 400 });
    }
  };
  return { fetchImpl, seen };
}

const clients: [string, () => RedisClient][] = [
  ['memory', () => createMemoryRedis()],
  [
    'upstash REST (fake endpoint)',
    () =>
      createUpstashRedis({
        url: 'https://example-mumbai.upstash.io/',
        token: 'test-token',
        fetch: fakeUpstash().fetchImpl,
      }),
  ],
];

describe.each(clients)('RedisClient contract: %s', (_name, make) => {
  it('ping, set/get/del', async () => {
    const r = make();
    expect(await r.ping()).toBe('PONG');
    expect(await r.get('k:missing')).toBeNull();
    expect(await r.set('k:1', 'v1')).toBe(true);
    expect(await r.get('k:1')).toBe('v1');
    expect(await r.del('k:1', 'k:missing')).toBe(1);
    expect(await r.del()).toBe(0);
    expect(await r.get('k:1')).toBeNull();
  });

  it('set nx only writes once (idempotency locks)', async () => {
    const r = make();
    expect(await r.set('lock:a', '1', { nx: true, exSeconds: 30 })).toBe(true);
    expect(await r.set('lock:a', '2', { nx: true })).toBe(false);
    expect(await r.get('lock:a')).toBe('1');
  });

  it('incr counts from zero; expire reports whether the key exists', async () => {
    const r = make();
    expect(await r.incr('ctr')).toBe(1);
    expect(await r.incr('ctr')).toBe(2);
    expect(await r.expire('ctr', 60)).toBe(true);
    expect(await r.expire('nope', 60)).toBe(false);
  });

  it('publish returns a subscriber count', async () => {
    expect(await make().publish('clinic:test', '{"type":"ping"}')).toBe(0);
  });

  it('rejects bad TTLs before sending', async () => {
    await expect(make().set('k', 'v', { exSeconds: 0 })).rejects.toBeInstanceOf(RedisError);
  });
});

describe('memory Redis TTL', () => {
  it('expires keys by the injected clock', async () => {
    let t = 0;
    const r = createMemoryRedis(() => t);
    await r.set('k', 'v', { exSeconds: 5 });
    t = 4_999;
    expect(await r.get('k')).toBe('v');
    t = 5_000;
    expect(await r.get('k')).toBeNull();
  });
});

describe('Upstash adapter specifics', () => {
  it('posts the command as a JSON array of strings with the bearer token', async () => {
    const f = fakeUpstash();
    const r = createUpstashRedis({
      url: 'https://example-mumbai.upstash.io',
      token: 'test-token',
      fetch: f.fetchImpl,
    });
    await r.set('k', 'v', { exSeconds: 10 });
    expect(f.seen[0]).toEqual({ auth: 'Bearer test-token', body: ['SET', 'k', 'v', 'EX', '10'] });
  });

  it('turns REST errors into RedisError', async () => {
    const r = createUpstashRedis({
      url: 'https://example-mumbai.upstash.io',
      token: 'wrong',
      fetch: fakeUpstash().fetchImpl,
    });
    await expect(r.ping()).rejects.toThrow('Upstash PING failed: Unauthorized');
    const bad = createUpstashRedis({
      url: 'https://example-mumbai.upstash.io',
      token: 't',
      fetch: () => Promise.resolve(new Response('<html>', { status: 502 })),
    });
    await expect(bad.ping()).rejects.toThrow('Upstash PING failed: HTTP 502');
  });

  it('needs both env vars, and an http(s) URL', () => {
    expect(() =>
      createUpstashRedisFromEnv({ UPSTASH_REDIS_REST_URL: 'https://x.upstash.io' }),
    ).toThrow(/UPSTASH_REDIS_REST_TOKEN/);
    expect(() => createUpstashRedis({ url: 'redis://x', token: 't' })).toThrow(/http/);
  });
});
