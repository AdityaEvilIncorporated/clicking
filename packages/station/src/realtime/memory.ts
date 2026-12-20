import { RedisError, withHelpers, type RedisArg, type RedisClient } from './types';

/**
 * In-memory Redis for tests and local dev: the commands RedisClient uses, with Redis reply
 * shapes. `now` is injectable so TTL tests don't sleep. PUBLISH reaches no one (0).
 */
export function createMemoryRedis(now: () => number = () => Date.now()): RedisClient {
  const data = new Map<string, { value: string; expiresAt?: number }>();
  const streams = new Map<
    string,
    { lastMs: number; lastSeq: number; entries: { id: string; fields: string[] }[] }
  >();
  const live = (key: string): { value: string; expiresAt?: number } | undefined => {
    const e = data.get(key);
    if (e?.expiresAt !== undefined && e.expiresAt <= now()) {
      data.delete(key);
      return undefined;
    }
    return e;
  };

  function compareStreamId(a: string, b: string): number {
    const [ams = '0', aseq = '0'] = a.split('-');
    const [bms = '0', bseq = '0'] = b.split('-');
    const dm = Number(ams) - Number(bms);
    return dm !== 0 ? dm : Number(aseq) - Number(bseq);
  }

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
        return rest.filter((k) => {
          const hadData = live(k) !== undefined && data.delete(k);
          const hadStream = streams.delete(k);
          return hadData || hadStream;
        }).length;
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
        const key = rest[0] ?? '';
        const e = live(key);
        if (!e && !streams.has(key)) return 0;
        if (e) e.expiresAt = now() + Number(rest[1]) * 1000;
        return 1;
      }
      case 'TTL': {
        const key = rest[0] ?? '';
        const e = live(key);
        if (!e) return -2;
        if (e.expiresAt === undefined) return -1;
        return Math.max(1, Math.ceil((e.expiresAt - now()) / 1000));
      }
      case 'PUBLISH':
        return 0;
      case 'XADD': {
        const key = rest[0] ?? '';
        let idx = 1;
        let maxLen: number | undefined;
        if (rest[idx]?.toUpperCase() === 'MAXLEN') {
          idx += 1;
          if (rest[idx] === '~' || rest[idx] === '=') idx += 1;
          maxLen = Number(rest[idx]);
          idx += 1;
        }
        const idSpec = rest[idx] ?? '*';
        const fields = rest.slice(idx + 1);
        let stream = streams.get(key);
        if (!stream) {
          stream = { lastMs: 0, lastSeq: 0, entries: [] };
          streams.set(key, stream);
        }
        let id = idSpec;
        if (idSpec === '*') {
          const ms = Math.max(now(), stream.lastMs);
          const seq = ms === stream.lastMs ? stream.lastSeq + 1 : 0;
          stream.lastMs = ms;
          stream.lastSeq = seq;
          id = `${ms}-${seq}`;
        }
        stream.entries.push({ id, fields });
        if (maxLen !== undefined && maxLen >= 0 && stream.entries.length > maxLen) {
          stream.entries.splice(0, stream.entries.length - maxLen);
        }
        return id;
      }
      case 'XRANGE': {
        const [key = '', start = '-', end = '+', maybeCount, countVal] = rest;
        const stream = streams.get(key);
        if (!stream) return [];
        const exclusive = start.startsWith('(');
        const startId = exclusive ? start.slice(1) : start;
        let items = stream.entries.filter((e) => {
          if (startId !== '-') {
            const cmp = compareStreamId(e.id, startId);
            if (exclusive ? cmp <= 0 : cmp < 0) return false;
          }
          if (end !== '+' && compareStreamId(e.id, end) > 0) return false;
          return true;
        });
        if (maybeCount?.toUpperCase() === 'COUNT' && countVal !== undefined) {
          items = items.slice(0, Number(countVal));
        }
        return items.map((e) => [e.id, e.fields]);
      }
      case 'XREVRANGE': {
        const [key = '', end = '+', start = '-', maybeCount, countVal] = rest;
        const stream = streams.get(key);
        if (!stream) return [];
        let items = [...stream.entries]
          .reverse()
          .filter((e) => {
            if (end !== '+' && compareStreamId(e.id, end) > 0) return false;
            if (start !== '-' && compareStreamId(e.id, start) < 0) return false;
            return true;
          });
        if (maybeCount?.toUpperCase() === 'COUNT' && countVal !== undefined) {
          items = items.slice(0, Number(countVal));
        }
        return items.map((e) => [e.id, e.fields]);
      }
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
