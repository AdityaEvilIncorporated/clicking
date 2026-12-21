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

export function createRateLimitStorage(env?: UpstashEnv, fetchImpl?: FetchLike): RateLimitStorage {
  if (env?.UPSTASH_REDIS_REST_URL && env?.UPSTASH_REDIS_REST_TOKEN) {
    return createRedisRateLimitStorage(createUpstashRedisFromEnv(env, fetchImpl));
  }
  return createMemoryRateLimitStorage();
}
