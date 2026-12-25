import {
  assertClinicId,
  type RealtimeBroker,
  type RealtimeMessage,
  type SseStreamOptions,
} from './broker';

const encoder = new TextEncoder();

export const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
} as const;

/** Formats one `RealtimeMessage` as an SSE frame (`id`, `event`, `data`). */
export function encodeSseFrame(msg: RealtimeMessage): string {
  const safeId = msg.id.replace(/[\r\n]/g, '');
  const safeType = msg.type.replace(/[\r\n]/g, '');
  return `id: ${safeId}\nevent: ${safeType}\ndata: ${JSON.stringify(msg)}\n\n`;
}

export function encodeSseComment(comment: string): string {
  return `: ${comment.replace(/[\r\n]/g, '')}\n\n`;
}

/**
 * Turns any `RealtimeBroker` into a `text/event-stream` HTTP `Response` with initial
 * `retry:` directive, periodic heartbeat comments, optional max lifetime, and clean abort.
 */
export async function createSseResponse(
  broker: RealtimeBroker,
  clinicId: string,
  options: SseStreamOptions = {},
): Promise<Response> {
  assertClinicId(clinicId);
  if (broker.streamResponse) {
    return broker.streamResponse(clinicId, options);
  }

  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const retryMs = options.retryMs ?? 1_000;
  const sub = await broker.subscribe(clinicId, {
    ...(options.lastEventId !== undefined ? { lastEventId: options.lastEventId } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });

  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let lifetimeTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer);
    if (lifetimeTimer !== undefined) clearTimeout(lifetimeTimer);
    sub.close();
  };

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(`retry: ${Math.max(100, Math.floor(retryMs))}\n: connected\n\n`),
      );

      if (heartbeatMs > 0) {
        heartbeatTimer = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(encodeSseComment('ping')));
          } catch {
            cleanup();
          }
        }, heartbeatMs);
      }

      if (options.maxDurationMs !== undefined && options.maxDurationMs > 0) {
        lifetimeTimer = setTimeout(() => {
          cleanup();
          try {
            controller.close();
          } catch {
            // already closed
          }
        }, options.maxDurationMs);
      }

      void (async () => {
        try {
          for await (const msg of sub) {
            if (closed) break;
            controller.enqueue(encoder.encode(encodeSseFrame(msg)));
          }
          if (!closed) {
            cleanup();
            controller.close();
          }
        } catch {
          cleanup();
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      })();
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(body, { status: 200, headers: SSE_HEADERS });
}

/**
 * Parses an SSE byte stream into `RealtimeMessage` objects. Ignores comment lines and `retry:`.
 * Also handles partial chunks split across TCP packets.
 */
export async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<RealtimeMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  const onAbort = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    while (!signal?.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

      let sep = buf.indexOf('\n\n');
      while (sep !== -1) {
        const block = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        const msg = parseSseBlock(block);
        if (msg) yield msg;
        sep = buf.indexOf('\n\n');
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}

function parseSseBlock(block: string): RealtimeMessage | null {
  let id: string | undefined;
  let event: string | undefined;
  const dataLines: string[] = [];

  for (const rawLine of block.split('\n')) {
    if (rawLine.length === 0 || rawLine.startsWith(':')) continue;
    const colon = rawLine.indexOf(':');
    const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
    const val = colon === -1 ? '' : rawLine.slice(colon + 1).replace(/^ /, '');
    if (field === 'id') id = val;
    else if (field === 'event') event = val;
    else if (field === 'data') dataLines.push(val);
  }

  if (dataLines.length === 0) return null;
  try {
    const parsed = JSON.parse(dataLines.join('\n')) as Partial<RealtimeMessage>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.clinicId !== 'string' || typeof parsed.type !== 'string') return null;
    return {
      id: id ?? parsed.id ?? '',
      clinicId: parsed.clinicId,
      eventId: typeof parsed.eventId === 'string' ? parsed.eventId : '',
      type: event ?? parsed.type,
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
