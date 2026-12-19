import { RedisError, withHelpers, type RedisArg, type RedisClient } from './types';

/**
 * In-memory Redis for tests and local dev: the commands RedisClient uses, with Redis reply
 * shapes. `now` is injectable so TTL tests don't sleep. PUBLISH reaches no one (0).
 */
export function createMemoryRedis(now: () => number = () => Date.now()): RedisClient {
  const data = new Map<string, { value: string; expiresAt?: number }>();
  const live = (key: string): { value: string; expiresAt?: number } | undefined => {
    const e = data.get(key);
    if (e?.expiresAt !== undefined && e.expiresAt <= now()) {
      data.delete(key);
      return undefined;
    }
    return e;
  };

  function run(args: RedisArg[]): unknown {
    const [cmd, ...rest] = args.map(String);
    switch (cmd?.toUpperCase()) {
      case 'PING':
        return 'PONG';
      case 'GET':
        return live(rest[0] ?? '')?.value ?? null;
      case 'SET': {
        const [key = '', value = '', ...opts] = rest;
        const upper = opts.map((o) => o.toUpperCase());
        if (upper.includes('NX') && live(key)) return null;
        const ex = upper.indexOf('EX');
        const entry: { value: string; expiresAt?: number } = { value };
        if (ex >= 0) entry.expiresAt = now() + Number(opts[ex + 1]) * 1000;
        data.set(key, entry);
        return 'OK';
      }
      case 'DEL':
        return rest.filter((k) => live(k) !== undefined && data.delete(k)).length;
      case 'INCR': {
        const key = rest[0] ?? '';
        const e = live(key);
        const n = e ? Number(e.value) : 0;
        if (!Number.isInteger(n))
          throw new RedisError('ERR value is not an integer or out of range');
        data.set(key, { ...e, value: String(n + 1) });
        return n + 1;
      }
      case 'EXPIRE': {
        const e = live(rest[0] ?? '');
        if (!e) return 0;
        e.expiresAt = now() + Number(rest[1]) * 1000;
        return 1;
      }
      case 'PUBLISH':
        return 0;
      default:
        throw new RedisError(`memory Redis does not support ${String(cmd)}`);
    }
  }

  return withHelpers('memory', (args) => {
    try {
      return Promise.resolve(run(args));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}
