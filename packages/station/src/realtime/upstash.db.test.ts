import { describe, expect, it } from 'vitest';
import { createUpstashRedis } from './upstash';

/*
 * Integration (pnpm test:db): the Upstash adapter against a real Redis through
 * serverless-redis-http (Upstash-compatible REST proxy) from docker-compose.dev.yml.
 * Dev-only placeholder token, loopback only.
 */
const r = createUpstashRedis({ url: 'http://127.0.0.1:8079', token: 'dev_only_not_secret' });

describe('Upstash REST adapter against real Redis (serverless-redis-http)', () => {
  it('round-trips commands', async () => {
    const key = `t015:${crypto.randomUUID()}`;
    expect(await r.ping()).toBe('PONG');
    expect(await r.set(key, 'v', { exSeconds: 30 })).toBe(true);
    expect(await r.set(key, 'w', { nx: true })).toBe(false);
    expect(await r.get(key)).toBe('v');
    expect(await r.expire(key, 60)).toBe(true);
    expect(await r.del(key)).toBe(1);
    expect(await r.incr(`${key}:n`)).toBe(1);
    expect(await r.del(`${key}:n`)).toBe(1);
    expect(await r.publish(`${key}:ch`, 'x')).toBe(0);
  });

  it('surfaces Redis errors', async () => {
    const key = `t015:${crypto.randomUUID()}`;
    await r.set(key, 'not-a-number', { exSeconds: 30 });
    await expect(r.incr(key)).rejects.toThrow(/Upstash INCR failed/);
  });
});
