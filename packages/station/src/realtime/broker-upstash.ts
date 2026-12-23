import {
  assertClinicId,
  createAsyncEventQueue,
  normalizeEventInput,
  RealtimeError,
  type RealtimeBroker,
  type RealtimeEventInput,
  type RealtimeMessage,
  type RealtimeSubscription,
  type SubscribeOptions,
} from './broker';
import type { RedisClient } from './types';

export interface UpstashRealtimeOptions {
  redis: RedisClient;
  /** Stream poll interval in ms (default 350ms -> well below <1s target). */
  pollIntervalMs?: number;
  /** Approximate Redis stream length retained per clinic (default 200). */
  maxBuffer?: number;
  /** Stream key TTL in seconds, refreshed on publish (default 3600). */
  ttlSeconds?: number;
  /**
   * Max polls per subscription before closing cleanly so SSE clients reconnect.
   * Keeps Cloudflare Workers under the 50-subrequest-per-invocation ceiling (default Infinity).
   */
  maxPolls?: number;
}

interface StreamPayload {
  eventId: string;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: string;
}

const STREAM_ID_RE = /^\d+-\d+$/;

function streamKey(clinicId: string): string {
  return `rt:clinic:${clinicId}`;
}

function parseStreamEntry(clinicId: string, raw: unknown): RealtimeMessage | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const id = String(raw[0]);
  const fields = raw[1];
  if (!Array.isArray(fields)) return null;
  let json: string | undefined;
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (String(fields[i]) === 'd') {
      json = String(fields[i + 1]);
      break;
    }
  }
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as Partial<StreamPayload>;
    if (typeof parsed.type !== 'string' || typeof parsed.eventId !== 'string') return null;
    return {
      id,
      clinicId,
      eventId: parsed.eventId,
      type: parsed.type,
      payload:
        parsed.payload && typeof parsed.payload === 'object' && !Array.isArray(parsed.payload)
          ? parsed.payload
          : {},
      occurredAt: typeof parsed.occurredAt === 'string' ? parsed.occurredAt : '',
    };
  } catch {
    return null;
  }
}

/**
 * Upstash REST-backed realtime broker using Redis Streams (`XADD` + `XRANGE` short polling).
 * Note: Upstash REST is stateless HTTP; polling inside a Worker hits Workers' 50-subrequest
 * ceiling unless `maxPolls` closes the SSE stream cleanly so EventSource reconnects with
 * `Last-Event-ID`. For Workers, prefer `ClinicRealtimeHub` (Durable Objects).
 */
export function createUpstashRealtime(options: UpstashRealtimeOptions): RealtimeBroker {
  const pollIntervalMs = options.pollIntervalMs ?? 350;
  const maxBuffer = options.maxBuffer ?? 200;
  const ttlSeconds = options.ttlSeconds ?? 3600;
  const maxPolls = options.maxPolls ?? Number.POSITIVE_INFINITY;

  return {
    kind: 'upstash',

    async publish(clinicId: string, event: RealtimeEventInput): Promise<RealtimeMessage> {
      assertClinicId(clinicId);
      const norm = normalizeEventInput(event);
      const key = streamKey(clinicId);
      const body: StreamPayload = {
        eventId: norm.eventId,
        type: norm.type,
        payload: norm.payload,
        occurredAt: norm.occurredAt,
      };
      const id = await options.redis.command([
        'XADD',
        key,
        'MAXLEN',
        '~',
        String(maxBuffer),
        '*',
        'd',
        JSON.stringify(body),
      ]);
      if (typeof id !== 'string' || !STREAM_ID_RE.test(id)) {
        throw new RealtimeError('Upstash XADD returned an unexpected stream id');
      }
      if (ttlSeconds > 0) {
        await options.redis.expire(key, ttlSeconds);
      }
      return {
        id,
        clinicId,
        eventId: norm.eventId,
        type: norm.type,
        payload: norm.payload,
        occurredAt: norm.occurredAt,
      };
    },

    async subscribe(
      clinicId: string,
      subOptions: SubscribeOptions = {},
    ): Promise<RealtimeSubscription> {
      assertClinicId(clinicId);
      const key = streamKey(clinicId);

      let cursor: string;
      if (subOptions.lastEventId && STREAM_ID_RE.test(subOptions.lastEventId)) {
        cursor = subOptions.lastEventId;
      } else {
        const latest = await options.redis.command(['XREVRANGE', key, '+', '-', 'COUNT', '1']);
        const first = Array.isArray(latest) ? latest[0] : undefined;
        cursor = Array.isArray(first) && typeof first[0] === 'string' ? first[0] : '0-0';
      }

      let timer: ReturnType<typeof setTimeout> | undefined;
      let stopped = false;
      let polls = 0;

      const queue = createAsyncEventQueue(() => {
        stopped = true;
        if (timer !== undefined) clearTimeout(timer);
      }, subOptions.signal);

      async function pollOnce(): Promise<void> {
        if (stopped || subOptions.signal?.aborted) return;
        polls += 1;
        try {
          const rows = await options.redis.command([
            'XRANGE',
            key,
            `(${cursor}`,
            '+',
            'COUNT',
            '50',
          ]);
          if (stopped) return;
          if (Array.isArray(rows)) {
            for (const row of rows) {
              const msg = parseStreamEntry(clinicId, row);
              if (msg) {
                cursor = msg.id;
                queue.push(msg);
              }
            }
          }
        } catch {
          // Transient poll errors are tolerated until the client reconnects or aborts.
        }
        if (stopped || polls >= maxPolls) {
          queue.close();
          return;
        }
        timer = setTimeout(() => {
          void pollOnce();
        }, pollIntervalMs);
      }

      if (!subOptions.signal?.aborted) {
        if (subOptions.lastEventId && STREAM_ID_RE.test(subOptions.lastEventId)) {
          void pollOnce();
        } else {
          timer = setTimeout(() => {
            void pollOnce();
          }, pollIntervalMs);
        }
      }

      return queue.subscription;
    },
  };
}
