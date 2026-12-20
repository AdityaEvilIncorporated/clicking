/**
 * Clinic-scoped realtime pub/sub + SSE fan-out port (T-016, D-022, D-031).
 *
 * Payloads must carry IDs, event names, and non-PII counters/versions only (AGENTS A1.3).
 * Never log payloads or include raw inputs in thrown errors (L-039).
 */

export type RealtimeProviderKind = 'memory' | 'durable-object' | 'upstash' | 'postgres';

export interface RealtimeEventInput {
  /** Single-line event name, e.g. `encounter.created`, `rx.approved`, `dock.updated`. */
  type: string;
  /** Opaque non-PII JSON object (IDs/counters only). */
  payload: Record<string, unknown>;
  /** Optional stable event UUID; defaults to a generated UUID. */
  eventId?: string;
  /** Optional ISO-8601 timestamp; defaults to now. */
  occurredAt?: string;
}

export interface RealtimeMessage {
  /** Monotonic SSE cursor (`id:` field), used for `Last-Event-ID` reconnect replay. */
  id: string;
  clinicId: string;
  eventId: string;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: string;
}

export interface SubscribeOptions {
  /** Cursor from client's `Last-Event-ID` header; replays missed events after this ID. */
  lastEventId?: string | null;
  /** Aborts the subscription cleanly when the caller/client disconnects. */
  signal?: AbortSignal;
}

export interface RealtimeSubscription extends AsyncIterable<RealtimeMessage> {
  close(): void;
}

export interface SseStreamOptions extends SubscribeOptions {
  /** Heartbeat comment interval in ms (default 15_000). Set 0 to disable. */
  heartbeatMs?: number;
  /** SSE `retry:` directive in ms (default 1_000). */
  retryMs?: number;
  /** Optional max stream lifetime in ms before closing cleanly so EventSource reconnects. */
  maxDurationMs?: number;
}

export interface RealtimeBroker {
  readonly kind: RealtimeProviderKind;
  publish(clinicId: string, event: RealtimeEventInput): Promise<RealtimeMessage>;
  subscribe(clinicId: string, options?: SubscribeOptions): Promise<RealtimeSubscription>;
  /** Optional direct HTTP SSE stream handler (used by the Durable Object adapter). */
  streamResponse?(clinicId: string, options?: SseStreamOptions): Promise<Response>;
}

export class RealtimeError extends Error {
  override name = 'RealtimeError';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_TYPE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

export function assertClinicId(clinicId: string): void {
  if (!UUID_RE.test(clinicId)) {
    throw new RealtimeError('clinicId must be a uuid');
  }
}

export function normalizeEventInput(event: RealtimeEventInput): {
  eventId: string;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: string;
} {
  if (!SAFE_TYPE_RE.test(event.type)) {
    throw new RealtimeError('event.type must be 1-128 safe single-line characters');
  }
  if (typeof event.payload !== 'object' || event.payload === null || Array.isArray(event.payload)) {
    throw new RealtimeError('event.payload must be a plain object');
  }
  const eventId = event.eventId ?? crypto.randomUUID();
  if (!UUID_RE.test(eventId)) {
    throw new RealtimeError('eventId must be a uuid');
  }
  const occurredAt = event.occurredAt ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(occurredAt))) {
    throw new RealtimeError('occurredAt must be a valid ISO timestamp');
  }
  return { eventId, type: event.type, payload: event.payload, occurredAt };
}

/**
 * Shared async queue helper used by polling/push subscriptions so backpressure and abort
 * handling stay consistent across adapters.
 */
export function createAsyncEventQueue(
  onClose: () => void,
  signal?: AbortSignal,
): {
  push: (msg: RealtimeMessage) => void;
  close: () => void;
  subscription: RealtimeSubscription;
} {
  const buffer: RealtimeMessage[] = [];
  const waiters: Array<(res: IteratorResult<RealtimeMessage>) => void> = [];
  let closed = false;

  function close(): void {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', close);
    onClose();
    while (waiters.length > 0) {
      waiters.shift()?.({ value: undefined, done: true });
    }
  }

  if (signal) {
    if (signal.aborted) {
      close();
    } else {
      signal.addEventListener('abort', close, { once: true });
    }
  }

  function push(msg: RealtimeMessage): void {
    if (closed) return;
    const waiter = waiters.shift();
    if (waiter) {
      waiter({ value: msg, done: false });
      return;
    }
    buffer.push(msg);
  }

  const subscription: RealtimeSubscription = {
    close,
    [Symbol.asyncIterator](): AsyncIterator<RealtimeMessage> {
      return {
        next(): Promise<IteratorResult<RealtimeMessage>> {
          const queued = buffer.shift();
          if (queued) return Promise.resolve({ value: queued, done: false });
          if (closed) return Promise.resolve({ value: undefined, done: true });
          return new Promise((resolve) => {
            waiters.push(resolve);
          });
        },
        return(): Promise<IteratorResult<RealtimeMessage>> {
          close();
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  };

  return { push, close, subscription };
}
