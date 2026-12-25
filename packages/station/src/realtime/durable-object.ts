import {
  assertClinicId,
  createAsyncEventQueue,
  normalizeEventInput,
  RealtimeError,
  type RealtimeBroker,
  type RealtimeEventInput,
  type RealtimeMessage,
  type RealtimeSubscription,
  type SseStreamOptions,
  type SubscribeOptions,
} from './broker';
import { encodeSseComment, encodeSseFrame, parseSseStream, SSE_HEADERS } from './sse';

export type SqlValue = ArrayBuffer | string | number | null;

export interface SqlStorageLike {
  exec<T extends Record<string, SqlValue>>(query: string, ...bindings: SqlValue[]): Iterable<T>;
}

export interface DurableObjectIdLike {
  toString(): string;
}

export interface DurableObjectStubLike {
  fetch(request: Request): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): DurableObjectIdLike;
  get(id: DurableObjectIdLike): DurableObjectStubLike;
}

export interface ClinicRealtimeHubOptions {
  sql: SqlStorageLike;
  /** Max buffered events retained per clinic DO for `Last-Event-ID` replay. Default 200. */
  maxBuffer?: number;
  /** Heartbeat interval in ms for connected SSE clients. Default 15_000 (0 disables). */
  heartbeatMs?: number;
  /** SSE retry directive in ms. Default 1_000. */
  retryMs?: number;
  /**
   * Number events from here on, for a store that starts empty after a restart (local-hub.ts). A
   * browser that comes back with an older number is told to load everything again. Default 0.
   */
  firstSeq?: number;
}

interface StoredRow extends Record<string, SqlValue> {
  seq: number;
  event_id: string;
  clinic_id: string;
  type: string;
  payload: string;
  occurred_at: string;
}

interface MinSeqRow extends Record<string, SqlValue> {
  min_seq: number | null;
}

const encoder = new TextEncoder();

/**
 * Runtime-agnostic Durable Object core for per-clinic SSE fan-out (T-016, D-022).
 * Uses SQLite storage (`ctx.storage.sql` on Workers Free plan) for monotonic sequence numbers
 * and `Last-Event-ID` reconnect replay, while fanning out live events in memory with <5 ms
 * latency and zero polling.
 */
export class ClinicRealtimeHubCore {
  private readonly sql: SqlStorageLike;
  private readonly maxBuffer: number;
  private readonly heartbeatMs: number;
  private readonly retryMs: number;
  private readonly firstSeq: number;
  private readonly clients = new Map<
    number,
    {
      controller: ReadableStreamDefaultController<Uint8Array>;
      timer?: ReturnType<typeof setInterval>;
    }
  >();
  private nextClientId = 1;
  private initialized = false;

  constructor(options: ClinicRealtimeHubOptions) {
    this.sql = options.sql;
    this.maxBuffer = options.maxBuffer ?? 200;
    this.heartbeatMs = options.heartbeatMs ?? 15_000;
    this.retryMs = options.retryMs ?? 1_000;
    this.firstSeq = options.firstSeq ?? 0;
  }

  private ensureSchema(): void {
    if (this.initialized) return;
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS rt_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL,
        clinic_id TEXT NOT NULL,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        occurred_at TEXT NOT NULL
      )`,
    );
    if (this.firstSeq > 0) {
      this.sql.exec(
        `INSERT INTO sqlite_sequence (name, seq) VALUES ('rt_events', ?)`,
        this.firstSeq - 1,
      );
    }
    this.initialized = true;
  }

  get activeClients(): number {
    return this.clients.size;
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const url = new URL(request.url);
    if (url.pathname === '/publish') {
      if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });
      return this.handlePublish(request);
    }
    if (url.pathname === '/stream') {
      if (request.method !== 'GET') return new Response('method not allowed', { status: 405 });
      return this.handleStream(request, url);
    }
    return new Response('not found', { status: 404 });
  }

  private async handlePublish(request: Request): Promise<Response> {
    let raw: { clinicId?: unknown; event?: RealtimeEventInput };
    try {
      raw = (await request.json()) as { clinicId?: unknown; event?: RealtimeEventInput };
    } catch {
      return Response.json({ error: 'invalid JSON' }, { status: 400 });
    }
    if (typeof raw.clinicId !== 'string' || !raw.event) {
      return Response.json({ error: 'clinicId and event are required' }, { status: 400 });
    }
    try {
      assertClinicId(raw.clinicId);
      const norm = normalizeEventInput(raw.event);
      const payloadJson = JSON.stringify(norm.payload);
      const inserted = [
        ...this.sql.exec<{ seq: number }>(
          `INSERT INTO rt_events (event_id, clinic_id, type, payload, occurred_at)
           VALUES (?, ?, ?, ?, ?)
           RETURNING seq`,
          norm.eventId,
          raw.clinicId,
          norm.type,
          payloadJson,
          norm.occurredAt,
        ),
      ];
      const seq = inserted[0]?.seq;
      if (typeof seq !== 'number') {
        throw new RealtimeError('failed to persist event sequence');
      }
      if (seq > this.maxBuffer) {
        this.sql.exec(`DELETE FROM rt_events WHERE seq <= ?`, seq - this.maxBuffer);
      }

      const msg: RealtimeMessage = {
        id: String(seq),
        clinicId: raw.clinicId,
        eventId: norm.eventId,
        type: norm.type,
        payload: norm.payload,
        occurredAt: norm.occurredAt,
      };
      this.broadcast(msg);
      return Response.json(msg, { status: 200 });
    } catch (err) {
      const message = err instanceof RealtimeError ? err.message : 'publish failed';
      return Response.json({ error: message }, { status: 400 });
    }
  }

  private handleStream(request: Request, url: URL): Response {
    const clinicId = url.searchParams.get('clinicId') ?? '';
    const lastEventId =
      request.headers.get('last-event-id') ?? url.searchParams.get('lastEventId') ?? null;
    const heartbeatParam = url.searchParams.get('heartbeatMs');
    const retryParam = url.searchParams.get('retryMs');
    const heartbeatMs = heartbeatParam !== null ? Number(heartbeatParam) : this.heartbeatMs;
    const retryMs = retryParam !== null ? Number(retryParam) : this.retryMs;

    const replayRows: StoredRow[] = [];
    let gapDetected = false;

    if (lastEventId !== null && lastEventId !== '') {
      const lastSeq = Number(lastEventId);
      if (Number.isInteger(lastSeq) && lastSeq >= 0) {
        const minRow = [
          ...this.sql.exec<MinSeqRow>(`SELECT MIN(seq) AS min_seq FROM rt_events`),
        ][0];
        if (minRow && typeof minRow.min_seq === 'number' && minRow.min_seq > lastSeq + 1) {
          gapDetected = true;
        }
        if (lastSeq < this.firstSeq) gapDetected = true;
        const rows = this.sql.exec<StoredRow>(
          `SELECT seq, event_id, clinic_id, type, payload, occurred_at
             FROM rt_events
            WHERE seq > ?
            ORDER BY seq ASC`,
          lastSeq,
        );
        for (const r of rows) replayRows.push(r);
      }
    }

    const clientId = this.nextClientId++;
    const removeClient = (): void => {
      const entry = this.clients.get(clientId);
      if (!entry) return;
      if (entry.timer !== undefined) clearInterval(entry.timer);
      this.clients.delete(clientId);
    };

    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const safeRetry = Number.isFinite(retryMs) && retryMs >= 100 ? Math.floor(retryMs) : 1000;
        controller.enqueue(encoder.encode(`retry: ${safeRetry}\n: connected\n\n`));
        if (gapDetected) {
          const resyncMsg: RealtimeMessage = {
            id: lastEventId ?? '0',
            clinicId: clinicId || replayRows[0]?.clinic_id || '',
            eventId: crypto.randomUUID(),
            type: 'realtime.resync',
            payload: { reason: 'buffer_expired' },
            occurredAt: new Date().toISOString(),
          };
          controller.enqueue(encoder.encode(encodeSseFrame(resyncMsg)));
        }
        for (const r of replayRows) {
          const msg = this.rowToMessage(r);
          if (msg) controller.enqueue(encoder.encode(encodeSseFrame(msg)));
        }

        const entry: {
          controller: ReadableStreamDefaultController<Uint8Array>;
          timer?: ReturnType<typeof setInterval>;
        } = { controller };
        if (Number.isFinite(heartbeatMs) && heartbeatMs > 0) {
          entry.timer = setInterval(() => {
            try {
              controller.enqueue(encoder.encode(encodeSseComment('ping')));
            } catch {
              removeClient();
            }
          }, heartbeatMs);
        }
        this.clients.set(clientId, entry);
      },
      cancel: () => {
        removeClient();
      },
    });

    return new Response(body, { status: 200, headers: SSE_HEADERS });
  }

  private rowToMessage(r: StoredRow): RealtimeMessage | null {
    try {
      const payload = JSON.parse(r.payload) as Record<string, unknown>;
      return {
        id: String(r.seq),
        clinicId: r.clinic_id,
        eventId: r.event_id,
        type: r.type,
        payload: payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {},
        occurredAt: r.occurred_at,
      };
    } catch {
      return null;
    }
  }

  private broadcast(msg: RealtimeMessage): void {
    if (this.clients.size === 0) return;
    const bytes = encoder.encode(encodeSseFrame(msg));
    for (const [id, entry] of this.clients) {
      try {
        entry.controller.enqueue(bytes);
      } catch {
        if (entry.timer !== undefined) clearInterval(entry.timer);
        this.clients.delete(id);
      }
    }
  }
}

/**
 * `RealtimeBroker` backed by one Cloudflare Durable Object (`ClinicRealtimeHub`) per clinic.
 */
export function createDurableObjectRealtime(namespace: DurableObjectNamespaceLike): RealtimeBroker {
  function stubFor(clinicId: string): DurableObjectStubLike {
    assertClinicId(clinicId);
    return namespace.get(namespace.idFromName(clinicId));
  }

  async function streamResponse(
    clinicId: string,
    options: SseStreamOptions = {},
  ): Promise<Response> {
    const params = new URLSearchParams({ clinicId });
    if (options.heartbeatMs !== undefined) params.set('heartbeatMs', String(options.heartbeatMs));
    if (options.retryMs !== undefined) params.set('retryMs', String(options.retryMs));
    const qs = params.toString();
    const headers = new Headers();
    if (options.lastEventId) headers.set('last-event-id', options.lastEventId);
    const req = new Request(`https://realtime.internal/stream${qs ? `?${qs}` : ''}`, {
      method: 'GET',
      headers,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    return stubFor(clinicId).fetch(req);
  }

  return {
    kind: 'durable-object',

    async publish(clinicId: string, event: RealtimeEventInput): Promise<RealtimeMessage> {
      const norm = normalizeEventInput(event);
      const res = await stubFor(clinicId).fetch(
        new Request('https://realtime.internal/publish', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ clinicId, event: norm }),
        }),
      );
      if (!res.ok) {
        throw new RealtimeError(`Durable Object publish failed: HTTP ${res.status}`);
      }
      return (await res.json()) as RealtimeMessage;
    },

    streamResponse,

    async subscribe(
      clinicId: string,
      options: SubscribeOptions = {},
    ): Promise<RealtimeSubscription> {
      const res = await streamResponse(clinicId, options);
      if (!res.ok || !res.body) {
        throw new RealtimeError(`Durable Object stream failed: HTTP ${res.status}`);
      }
      const body = res.body;
      const controller = new AbortController();
      const onParentAbort = (): void => controller.abort();
      options.signal?.addEventListener('abort', onParentAbort, { once: true });

      const queue = createAsyncEventQueue(() => {
        options.signal?.removeEventListener('abort', onParentAbort);
        controller.abort();
      }, controller.signal);

      void (async () => {
        try {
          for await (const msg of parseSseStream(body, controller.signal)) {
            if (msg.type === 'realtime.resync') continue;
            queue.push(msg);
          }
        } catch {
          // stream aborted or closed
        } finally {
          queue.close();
        }
      })();

      return queue.subscription;
    },
  };
}
