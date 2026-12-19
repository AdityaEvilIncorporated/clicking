import { RedisError, withHelpers, type RedisArg, type RedisClient } from './types';

/*
 * Upstash Redis over its REST API (POST the command as a JSON array, Bearer token). Also works
 * against any Upstash-compatible REST proxy, e.g. serverless-redis-http in docker-compose.dev.yml.
 * Region: the Upstash database must be created in Mumbai (ap-south-1, D-019).
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface UpstashOptions {
  url: string;
  token: string;
  fetch?: FetchLike;
}

export function createUpstashRedis(options: UpstashOptions): RedisClient {
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const url = options.url.replace(/\/+$/, '');
  if (!/^https?:\/\//.test(url)) throw new RedisError('Upstash URL must be http(s)');

  async function command(args: RedisArg[]): Promise<unknown> {
    const res = await doFetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(args.map(String)),
    });
    let body: { result?: unknown; error?: unknown };
    try {
      body = (await res.json()) as { result?: unknown; error?: unknown };
    } catch {
      throw new RedisError(`Upstash ${String(args[0])} failed: HTTP ${res.status}`);
    }
    if (!res.ok || body.error !== undefined) {
      // Redis error text names the problem (e.g. WRONGTYPE), never the stored value.
      const msg = typeof body.error === 'string' ? body.error : `HTTP ${res.status}`;
      throw new RedisError(`Upstash ${String(args[0])} failed: ${msg}`);
    }
    return body.result ?? null;
  }

  return withHelpers('upstash', command);
}

/** Env names as in .env.example. */
export interface UpstashEnv {
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
}

export function createUpstashRedisFromEnv(env: UpstashEnv, fetchImpl?: FetchLike): RedisClient {
  if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) {
    throw new RedisError('UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be set');
  }
  return createUpstashRedis({
    url: env.UPSTASH_REDIS_REST_URL,
    token: env.UPSTASH_REDIS_REST_TOKEN,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
}
