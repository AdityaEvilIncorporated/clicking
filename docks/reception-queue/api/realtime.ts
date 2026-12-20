import {
  createMemoryRedis,
  createUpstashRedisFromEnv,
  type RedisClient,
} from '@clinic-os/station/realtime';

/**
 * SSE + Redis Pub/Sub realtime hub for `reception-queue` (D-022).
 * Payloads carry event types and version numbers only — zero PII ever enters Redis or SSE frames.
 */
export type QueueRealtimeEventType =
  | 'connected'
  | 'queue.updated'
  | 'print_tray.updated';

export interface QueueRealtimePayload {
  type: QueueRealtimeEventType;
  clinicId: string;
  version: number;
  at: string;
}

export interface QueueRealtimeHub {
  readonly redis: RedisClient;
  publish(clinicId: string, type: Exclude<QueueRealtimeEventType, 'connected'>): Promise<number>;
  getVersion(clinicId: string): Promise<number>;
  subscribe(clinicId: string, listener: (payload: QueueRealtimePayload) => void): () => void;
}

const versionKey = (clinicId: string): string => `clinic:${clinicId}:rq:v`;
const channelName = (clinicId: string): string => `clinic:${clinicId}:reception-queue`;

export function createQueueRealtimeHub(redis: RedisClient = createMemoryRedis()): QueueRealtimeHub {
  const listeners = new Map<string, Set<(payload: QueueRealtimePayload) => void>>();

  return {
    redis,
    async getVersion(clinicId) {
      const raw = await redis.get(versionKey(clinicId));
      const parsed = raw ? Number(raw) : 0;
      return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
    },
    async publish(clinicId, type) {
      const version = await redis.incr(versionKey(clinicId));
      const payload: QueueRealtimePayload = {
        type,
        clinicId,
        version,
        at: new Date().toISOString(),
      };
      await redis.publish(channelName(clinicId), JSON.stringify(payload));
      const set = listeners.get(clinicId);
      if (set) {
        for (const listener of set) {
          try {
            listener(payload);
          } catch {
            // Never allow one disconnected listener to break other subscribers.
          }
        }
      }
      return version;
    },
    subscribe(clinicId, listener) {
      let set = listeners.get(clinicId);
      if (!set) {
        set = new Set();
        listeners.set(clinicId, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(clinicId);
      };
    },
  };
}

export function resolveRedisFromEnv(env: Record<string, unknown> | undefined): RedisClient {
  const url = typeof env?.UPSTASH_REDIS_REST_URL === 'string' ? env.UPSTASH_REDIS_REST_URL : undefined;
  const token =
    typeof env?.UPSTASH_REDIS_REST_TOKEN === 'string' ? env.UPSTASH_REDIS_REST_TOKEN : undefined;
  if (url && token) {
    return createUpstashRedisFromEnv({
      UPSTASH_REDIS_REST_URL: url,
      UPSTASH_REDIS_REST_TOKEN: token,
    });
  }
  return createMemoryRedis();
}

export interface SseStreamOptions {
  hub: QueueRealtimeHub;
  clinicId: string;
  signal?: AbortSignal;
  /** Cross-isolate Redis version poll interval when Upstash is active (0 disables polling). */
  pollIntervalMs?: number;
  /** Keepalive comment interval in ms (0 disables keepalive). */
  keepaliveMs?: number;
}

function encodeSseFrame(event: string, data: unknown): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function createQueueSseResponse(opts: SseStreamOptions): Response {
  const encoder = new TextEncoder();
  const pollMs = opts.pollIntervalMs ?? (opts.hub.redis.kind === 'upstash' ? 2500 : 0);
  const keepaliveMs = opts.keepaliveMs ?? 25_000;
  const maxPolls = 40;
  let cleanup = (): void => undefined;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      let pollCount = 0;
      let lastVersion = await opts.hub.getVersion(opts.clinicId).catch(() => 0);

      const safeEnqueue = (chunk: Uint8Array) => {
        if (closed) return;
        try {
          controller.enqueue(chunk);
        } catch {
          close();
        }
      };

      const close = () => {
        if (closed) return;
        closed = true;
        cleanup();
        try {
          controller.close();
        } catch {
          // Stream may already be closed.
        }
      };

      const unsubscribe = opts.hub.subscribe(opts.clinicId, (payload) => {
        if (payload.version > lastVersion) lastVersion = payload.version;
        safeEnqueue(encodeSseFrame(payload.type, payload));
      });

      const pollTimer =
        pollMs > 0
          ? setInterval(() => {
              pollCount += 1;
              if (pollCount > maxPolls) {
                safeEnqueue(encoder.encode(`retry: ${pollMs}\n\n`));
                close();
                return;
              }
              void opts.hub
                .getVersion(opts.clinicId)
                .then((v) => {
                  if (v > lastVersion) {
                    lastVersion = v;
                    safeEnqueue(
                      encodeSseFrame('queue.updated', {
                        type: 'queue.updated',
                        clinicId: opts.clinicId,
                        version: v,
                        at: new Date().toISOString(),
                      }),
                    );
                  }
                })
                .catch(() => undefined);
            }, pollMs)
          : null;

      const keepaliveTimer =
        keepaliveMs > 0
          ? setInterval(() => {
              safeEnqueue(encoder.encode(': keepalive\n\n'));
            }, keepaliveMs)
          : null;

      const onAbort = () => close();
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      cleanup = () => {
        unsubscribe();
        if (pollTimer) clearInterval(pollTimer);
        if (keepaliveTimer) clearInterval(keepaliveTimer);
        opts.signal?.removeEventListener('abort', onAbort);
      };

      safeEnqueue(
        encodeSseFrame('connected', {
          type: 'connected',
          clinicId: opts.clinicId,
          version: lastVersion,
          at: new Date().toISOString(),
        }),
      );
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    },
  });
}
