import { createMemoryRedis } from './memory';
import type { RedisClient } from './types';
import { createUpstashRedisFromEnv, type FetchLike, type UpstashEnv } from './upstash';

/**
 * Distributed rate-limit storage compatible with Better Auth's `rateLimit.customStorage`
 * (T-031). Uses Upstash Redis REST when configured, with an in-memory Redis fallback for tests
 * and local dev without Redis. Keys contain IP/route identifiers only, never PII.
 */
export interface RateLimitRule {
  window: number;
  max: number;
}

export interface RateLimitConsumeResult {
  allowed: boolean;
  retryAfter: number | null;
}

export interface RateLimitStorage {
  consume(key: string, rule: RateLimitRule): Promise<RateLimitConsumeResult>;
}

const DEFAULT_PREFIX = 'cos:rl:';

export function createRedisRateLimitStorage(
  redis: RedisClient,
  options: { prefix?: string } = {},
): RateLimitStorage {
  const prefix = options.prefix ?? DEFAULT_PREFIX;
  return {
    async consume(key: string, rule: RateLimitRule): Promise<RateLimitConsumeResult> {
      const redisKey = `${prefix}${key}`;
      const count = await redis.incr(redisKey);
      if (count === 1) {
        await redis.expire(redisKey, rule.window);
      }
      if (count > rule.max) {
        const rawTtl = Number(await redis.command(['TTL', redisKey]));
        if (rawTtl === -1) {
          await redis.expire(redisKey, rule.window);
        }
        return {
          allowed: false,
          retryAfter: rawTtl > 0 ? rawTtl : rule.window,
        };
      }
      return { allowed: true, retryAfter: null };
    },
  };
}

export function createMemoryRateLimitStorage(now?: () => number): RateLimitStorage {
  return createRedisRateLimitStorage(createMemoryRedis(now));
}

/**
 * Counts for the API on our own server (T-139). One process answers every call there, so its memory
 * is the shared store that Workers need Upstash for. Same counting as above: the window starts with
 * the first try. Unlike createMemoryRedis it forgets what has ended, because it runs for weeks.
 * A restart sets the counts to zero.
 */
export function createServerRateLimitStorage(
  options: { now?: () => number; maxKeys?: number } = {},
): RateLimitStorage {
  const now = options.now ?? Date.now;
  const maxKeys = options.maxKeys ?? 50_000;
  const counts = new Map<string, { count: number; endsAt: number }>();
  let cleanAt = 0;
  const clean = (time: number): void => {
    for (const [key, c] of counts) if (c.endsAt <= time) counts.delete(key);
    cleanAt = time + 60_000;
  };
  return {
    consume(key, rule) {
      const time = now();
      if (time >= cleanAt) clean(time);
      let c = counts.get(key);
      if (!c || c.endsAt <= time) {
        counts.delete(key);
        // Full only under a large attack. The oldest makes room, so that memory has a limit.
        if (counts.size >= maxKeys) counts.delete(counts.keys().next().value as string);
        counts.set(key, (c = { count: 0, endsAt: time + rule.window * 1000 }));
      }
      c.count += 1;
      return Promise.resolve(
        c.count > rule.max
          ? { allowed: false, retryAfter: Math.max(1, Math.ceil((c.endsAt - time) / 1000)) }
          : { allowed: true, retryAfter: null },
      );
    },
  };
}

export function createRateLimitStorage(env?: UpstashEnv, fetchImpl?: FetchLike): RateLimitStorage {
  if (env?.UPSTASH_REDIS_REST_URL && env?.UPSTASH_REDIS_REST_TOKEN) {
    return createRedisRateLimitStorage(createUpstashRedisFromEnv(env, fetchImpl));
  }
  return createMemoryRateLimitStorage();
}
