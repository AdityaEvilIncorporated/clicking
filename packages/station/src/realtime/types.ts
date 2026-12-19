/**
 * Redis port for packages/station/realtime (T-015). Upstash-compatible: the production adapter
 * talks to Upstash's REST API with fetch, which works on Cloudflare Workers (no TCP Redis
 * client, no SDK). How live events fan out to SSE clients (Redis pub/sub, a polling stream or
 * Durable Objects) is decided by T-016 (D-022); this interface only covers the commands.
 * Keys and values must never contain PII (use ids).
 */
export type RedisArg = string | number;

export interface SetOptions {
  /** Expire after this many seconds. */
  exSeconds?: number;
  /** Only set if the key does not exist. */
  nx?: boolean;
}

export interface RedisClient {
  /** Which backend this is (`upstash`, `memory`). */
  readonly kind: string;
  ping(): Promise<string>;
  get(key: string): Promise<string | null>;
  /** True if the value was written (false when `nx` and the key existed). */
  set(key: string, value: string, options?: SetOptions): Promise<boolean>;
  del(...keys: string[]): Promise<number>;
  incr(key: string): Promise<number>;
  /** True if the key exists and now has a TTL. */
  expire(key: string, seconds: number): Promise<boolean>;
  /** Number of subscribers that received it. Fan-out design: T-016. */
  publish(channel: string, message: string): Promise<number>;
  /** One raw command, for what the typed helpers don't cover yet. */
  command(args: RedisArg[]): Promise<unknown>;
}

export class RedisError extends Error {
  override name = 'RedisError';
}

export function setArgs(key: string, value: string, options: SetOptions = {}): RedisArg[] {
  const args: RedisArg[] = ['SET', key, value];
  if (options.exSeconds !== undefined) {
    if (!Number.isInteger(options.exSeconds) || options.exSeconds <= 0) {
      throw new RedisError('exSeconds must be a positive integer');
    }
    args.push('EX', options.exSeconds);
  }
  if (options.nx) args.push('NX');
  return args;
}

/** Typed helpers on top of any `command` implementation, so adapters only implement one call. */
export function withHelpers(
  kind: string,
  command: (args: RedisArg[]) => Promise<unknown>,
): RedisClient {
  const asInt = (v: unknown): number => {
    if (typeof v !== 'number') throw new RedisError('unexpected Redis reply');
    return v;
  };
  return {
    kind,
    command,
    ping: async () => String(await command(['PING'])),
    get: async (key) => {
      const v = await command(['GET', key]);
      return v === null || v === undefined ? null : String(v);
    },
    set: async (key, value, options) => (await command(setArgs(key, value, options))) === 'OK',
    del: async (...keys) => (keys.length === 0 ? 0 : asInt(await command(['DEL', ...keys]))),
    incr: async (key) => asInt(await command(['INCR', key])),
    expire: async (key, seconds) => asInt(await command(['EXPIRE', key, seconds])) === 1,
    publish: async (channel, message) => asInt(await command(['PUBLISH', channel, message])),
  };
}
