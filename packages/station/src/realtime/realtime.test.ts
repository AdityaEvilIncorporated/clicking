import { describe, expect, it } from 'vitest';
import {
  ClinicRealtimeHubCore,
  createDurableObjectRealtime,
  createMemoryRateLimitStorage,
  createMemoryRealtime,
  createMemoryRedis,
  createPostgresRealtime,
  createRateLimitStorage,
  createServerRateLimitStorage,
  createRealtimeBroker,
  createRedisRateLimitStorage,
  createSseResponse,
  createUpstashRealtime,
  createUpstashRedis,
  encodeSseFrame,
  parseSseStream,
  RealtimeError,
  selectRealtimeKind,
  type DurableObjectIdLike,
  type DurableObjectNamespaceLike,
  type OutboxRealtimeRow,
  type PostgresRealtimeStore,
  type RealtimeBroker,
  type RealtimeMessage,
  type SqlStorageLike,
  type SqlValue,
} from './index';

const CLINIC_A = '11111111-1111-4111-8111-111111111111';
const CLINIC_B = '22222222-2222-4222-8222-222222222222';

/** Minimal in-memory SqlStorage mock matching Cloudflare Workers DO SQLite semantics for tests. */
function createMockSqlStorage(): SqlStorageLike {
  let nextSeq = 0;
  const rows: Array<{
    seq: number;
    event_id: string;
    clinic_id: string;
    type: string;
    payload: string;
    occurred_at: string;
  }> = [];

  return {
    exec<T extends Record<string, SqlValue>>(query: string, ...bindings: SqlValue[]): Iterable<T> {
      const q = query.trim();
      if (q.startsWith('CREATE TABLE')) return [];
      if (q.startsWith('INSERT INTO rt_events')) {
        const seq = ++nextSeq;
        rows.push({
          seq,
          event_id: String(bindings[0]),
          clinic_id: String(bindings[1]),
          type: String(bindings[2]),
          payload: String(bindings[3]),
          occurred_at: String(bindings[4]),
        });
        return [{ seq } as unknown as T];
      }
      if (q.startsWith('DELETE FROM rt_events')) {
        const cutoff = Number(bindings[0]);
        while (rows.length > 0 && (rows[0]?.seq ?? 0) <= cutoff) {
          rows.shift();
        }
        return [];
      }
      if (q.startsWith('SELECT MIN(seq)')) {
        const minSeq = rows[0]?.seq ?? null;
        return [{ min_seq: minSeq } as unknown as T];
      }
      if (q.startsWith('SELECT seq,')) {
        const afterSeq = Number(bindings[0]);
        return rows.filter((r) => r.seq > afterSeq) as unknown as T[];
      }
      throw new Error(`Unexpected SQL in mock: ${q}`);
    },
  };
}

function createFakeDoNamespace(options: { maxBuffer?: number } = {}): {
  namespace: DurableObjectNamespaceLike;
  hubs: Map<string, ClinicRealtimeHubCore>;
} {
  const hubs = new Map<string, ClinicRealtimeHubCore>();
  const namespace: DurableObjectNamespaceLike = {
    idFromName(name: string): DurableObjectIdLike {
      return { toString: () => name };
    },
    get(id: DurableObjectIdLike) {
      const key = id.toString();
      let hub = hubs.get(key);
      if (!hub) {
        hub = new ClinicRealtimeHubCore({
          sql: createMockSqlStorage(),
          heartbeatMs: 0,
          ...(options.maxBuffer !== undefined ? { maxBuffer: options.maxBuffer } : {}),
        });
        hubs.set(key, hub);
      }
      return {
        fetch: (req: Request) => hub.fetch(req),
      };
    },
  };
  return { namespace, hubs };
}

function createFakePostgresStore(): PostgresRealtimeStore {
  const rows: OutboxRealtimeRow[] = [];
  return {
    insertEvent(_clinicId: string, event: OutboxRealtimeRow): Promise<void> {
      if (!rows.some((r) => r.clinicId === event.clinicId && r.id === event.id)) {
        rows.push(event);
      }
      return Promise.resolve();
    },
    listSince(clinicId: string, sinceIso: string, limit: number): Promise<OutboxRealtimeRow[]> {
      const sinceMs = Date.parse(sinceIso);
      return Promise.resolve(
        rows
          .filter((r) => r.clinicId === clinicId && Date.parse(r.occurredAt) >= sinceMs)
          .sort(
            (a, b) =>
              Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || a.id.localeCompare(b.id),
          )
          .slice(0, limit),
      );
    },
  };
}

function fakeUpstashRestFetch() {
  const backing = createMemoryRedis();
  return async (_url: string, init?: RequestInit): Promise<Response> => {
    const args = JSON.parse(String(init?.body)) as string[];
    return Response.json({ result: await backing.command(args) });
  };
}

async function takeMessages(
  iter: AsyncIterable<RealtimeMessage>,
  count: number,
  timeoutMs = 2000,
): Promise<RealtimeMessage[]> {
  const out: RealtimeMessage[] = [];
  const iterator = iter[Symbol.asyncIterator]();
  const timer = setTimeout(() => {
    void iterator.return?.();
  }, timeoutMs);
  try {
    while (out.length < count) {
      const step = await iterator.next();
      if (step.done) break;
      out.push(step.value);
    }
  } finally {
    clearTimeout(timer);
    await iterator.return?.();
  }
  return out;
}

const brokerFactories: Array<[string, () => RealtimeBroker]> = [
  ['memory', () => createMemoryRealtime()],
  ['durable-object', () => createDurableObjectRealtime(createFakeDoNamespace().namespace)],
  [
    'upstash (REST)',
    () =>
      createUpstashRealtime({
        redis: createUpstashRedis({
          url: 'https://example-mumbai.upstash.io',
          token: 'test-token',
          fetch: fakeUpstashRestFetch(),
        }),
        pollIntervalMs: 15,
      }),
  ],
  [
    'postgres (outbox fallback)',
    () =>
      createPostgresRealtime({
        store: createFakePostgresStore(),
        pollIntervalMs: 15,
      }),
  ],
];

describe.each(brokerFactories)('RealtimeBroker contract: %s', (_name, makeBroker) => {
  it('delivers published events to active subscribers and isolates clinics', async () => {
    const broker = makeBroker();
    const acA = new AbortController();
    const acB = new AbortController();
    const subA = await broker.subscribe(CLINIC_A, { signal: acA.signal });
    const subB = await broker.subscribe(CLINIC_B, { signal: acB.signal });

    const readingA = takeMessages(subA, 2);
    const readingB = takeMessages(subB, 1);

    const p1 = await broker.publish(CLINIC_A, {
      type: 'encounter.created',
      payload: { encounter_id: CLINIC_A, token_number: 1 },
    });
    await broker.publish(CLINIC_B, {
      type: 'rx.approved',
      payload: { prescription_id: CLINIC_B },
    });
    const p2 = await broker.publish(CLINIC_A, {
      type: 'invoice.paid',
      payload: { invoice_id: CLINIC_A, amount_paise: 50000 },
    });

    const [gotA, gotB] = await Promise.all([readingA, readingB]);
    acA.abort();
    acB.abort();

    expect(gotA.map((m) => m.eventId)).toEqual([p1.eventId, p2.eventId]);
    expect(gotA.every((m) => m.clinicId === CLINIC_A)).toBe(true);
    expect(gotB).toHaveLength(1);
    expect(gotB[0]?.clinicId).toBe(CLINIC_B);
    expect(gotB[0]?.type).toBe('rx.approved');
  });

  it('fans out one publish to multiple subscribers in the same clinic', async () => {
    const broker = makeBroker();
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const sub1 = await broker.subscribe(CLINIC_A, { signal: ac1.signal });
    const sub2 = await broker.subscribe(CLINIC_A, { signal: ac2.signal });

    const r1 = takeMessages(sub1, 1);
    const r2 = takeMessages(sub2, 1);

    const published = await broker.publish(CLINIC_A, {
      type: 'encounter.created',
      payload: { token_number: 7 },
    });

    const [m1, m2] = await Promise.all([r1, r2]);
    ac1.abort();
    ac2.abort();

    expect(m1[0]?.eventId).toBe(published.eventId);
    expect(m2[0]?.eventId).toBe(published.eventId);
  });

  it('replays missed events on reconnect via Last-Event-ID without duplicates', async () => {
    const broker = makeBroker();
    const ac1 = new AbortController();
    const sub1 = await broker.subscribe(CLINIC_A, { signal: ac1.signal });

    const firstRead = takeMessages(sub1, 1);
    const ev1 = await broker.publish(CLINIC_A, {
      type: 'encounter.created',
      payload: { token_number: 1 },
      occurredAt: new Date(Date.now() + 5).toISOString(),
    });
    const [first] = await firstRead;
    ac1.abort();
    expect(first?.id).toBe(ev1.id);

    // Offline window: 2 events published while client is disconnected.
    const t2 = new Date(Date.now() + 20).toISOString();
    const t3 = new Date(Date.now() + 30).toISOString();
    const ev2 = await broker.publish(CLINIC_A, {
      type: 'rx.approved',
      payload: { token_number: 2 },
      occurredAt: t2,
    });
    const ev3 = await broker.publish(CLINIC_A, {
      type: 'invoice.paid',
      payload: { token_number: 3 },
      occurredAt: t3,
    });

    // Reconnect passing Last-Event-ID from ev1.
    const ac2 = new AbortController();
    const sub2 = await broker.subscribe(CLINIC_A, {
      lastEventId: ev1.id,
      signal: ac2.signal,
    });
    const replayed = await takeMessages(sub2, 2);
    ac2.abort();

    expect(replayed.map((m) => m.eventId)).toEqual([ev2.eventId, ev3.eventId]);
  });

  it('validates clinicId and event fields without echoing payloads', async () => {
    const broker = makeBroker();
    await expect(
      broker.publish('not-a-uuid', { type: 'encounter.created', payload: {} }),
    ).rejects.toBeInstanceOf(RealtimeError);
    await expect(
      broker.publish(CLINIC_A, { type: 'bad\nevent', payload: { secret: 'PATIENT_SECRET' } }),
    ).rejects.toSatisfy((err: unknown) => {
      return err instanceof RealtimeError && !err.message.includes('PATIENT_SECRET');
    });
  });
});

describe('SSE framing, streaming, and parser', () => {
  it('encodes SSE frames and parses chunked streams across TCP boundaries', async () => {
    const broker = createMemoryRealtime();
    const ac = new AbortController();
    const res = await createSseResponse(broker, CLINIC_A, {
      heartbeatMs: 0,
      retryMs: 500,
      signal: ac.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reader = parseSseStream(res.body as ReadableStream<Uint8Array>, ac.signal);
    const published = await broker.publish(CLINIC_A, {
      type: 'encounter.created',
      payload: { token_number: 12 },
    });
    const next = await reader.next();
    ac.abort();

    expect(next.done).toBe(false);
    expect(next.value?.id).toBe(published.id);
    expect(next.value?.type).toBe('encounter.created');
    expect(next.value?.payload).toEqual({ token_number: 12 });
  });

  it('parses frames split mid-line across chunks', async () => {
    const frame = encodeSseFrame({
      id: '42',
      clinicId: CLINIC_A,
      eventId: CLINIC_A,
      type: 'rx.approved',
      payload: { prescription_version: 2 },
      occurredAt: '2026-12-20T07:00:00.000Z',
    });
    const enc = new TextEncoder();
    const bytes = enc.encode(`retry: 500\n: connected\n\n${frame}`);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 19));
        controller.enqueue(bytes.subarray(19, 45));
        controller.enqueue(bytes.subarray(45));
        controller.close();
      },
    });
    const msgs: RealtimeMessage[] = [];
    for await (const m of parseSseStream(body)) msgs.push(m);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.id).toBe('42');
    expect(msgs[0]?.payload).toEqual({ prescription_version: 2 });
  });

  it('closes cleanly after maxDurationMs so EventSource reconnects', async () => {
    const broker = createMemoryRealtime();
    const res = await createSseResponse(broker, CLINIC_A, {
      heartbeatMs: 0,
      maxDurationMs: 40,
    });
    const text = await res.text();
    expect(text).toContain('retry: 1000');
  });
});

describe('Durable Object hub specifics', () => {
  it('emits realtime.resync when Last-Event-ID is older than retained ring buffer', async () => {
    const { namespace, hubs } = createFakeDoNamespace({ maxBuffer: 2 });
    const broker = createDurableObjectRealtime(namespace);

    const m1 = await broker.publish(CLINIC_A, { type: 'encounter.created', payload: { n: 1 } });
    await broker.publish(CLINIC_A, { type: 'encounter.created', payload: { n: 2 } });
    await broker.publish(CLINIC_A, { type: 'encounter.created', payload: { n: 3 } });
    await broker.publish(CLINIC_A, { type: 'encounter.created', payload: { n: 4 } });

    const res = await broker.streamResponse?.(CLINIC_A, {
      lastEventId: m1.id,
      heartbeatMs: 0,
    });
    expect(res?.status).toBe(200);

    const ac = new AbortController();
    const seen: RealtimeMessage[] = [];
    for await (const msg of parseSseStream(res?.body as ReadableStream<Uint8Array>, ac.signal)) {
      seen.push(msg);
      if (seen.length === 3) ac.abort();
    }
    expect(seen.map((m) => m.type)).toEqual([
      'realtime.resync',
      'encounter.created',
      'encounter.created',
    ]);
    expect(seen[1]?.payload).toEqual({ n: 3 });
    expect(seen[2]?.payload).toEqual({ n: 4 });
    // Client list cleaned up after abort/cancel.
    await new Promise((r) => setTimeout(r, 10));
    expect(hubs.get(CLINIC_A)?.activeClients).toBe(0);
  });
});

describe('Upstash subrequest cap', () => {
  it('stops polling cleanly after maxPolls to stay below Workers 50-subrequest limit', async () => {
    const broker = createUpstashRealtime({
      redis: createMemoryRedis(),
      pollIntervalMs: 5,
      maxPolls: 3,
    });
    const sub = await broker.subscribe(CLINIC_A);
    const items = await takeMessages(sub, 10, 500);
    expect(items).toEqual([]);
  });
});

describe('Provider selection (D-022 & D-031)', () => {
  it('prefers Durable Object on Workers, then Upstash, then Postgres fallback, then memory', () => {
    const { namespace } = createFakeDoNamespace();
    expect(
      selectRealtimeKind(
        {
          REALTIME_HUB: namespace,
          UPSTASH_REDIS_REST_URL: 'https://x.upstash.io',
          UPSTASH_REDIS_REST_TOKEN: 'tok',
        },
        true,
      ),
    ).toBe('durable-object');

    expect(
      selectRealtimeKind(
        {
          UPSTASH_REDIS_REST_URL: 'https://x.upstash.io',
          UPSTASH_REDIS_REST_TOKEN: 'tok',
        },
        true,
      ),
    ).toBe('upstash');

    expect(selectRealtimeKind({}, true)).toBe('postgres');
    expect(selectRealtimeKind({}, false)).toBe('memory');
    expect(selectRealtimeKind({ REALTIME_PROVIDER: 'postgres' }, true)).toBe('postgres');
    expect(() => selectRealtimeKind({ REALTIME_PROVIDER: 'unknown' }, false)).toThrow(
      RealtimeError,
    );
  });

  it('constructs the matching broker from env', () => {
    const broker = createRealtimeBroker({
      env: {},
      postgresStore: createFakePostgresStore(),
    });
    expect(broker.kind).toBe('postgres');
  });
});

describe('Auth rate-limit storage (T-031)', () => {
  it.each([
    ['memory Redis', (now: () => number) => createMemoryRateLimitStorage(now)],
    ['our own server', (now: () => number) => createServerRateLimitStorage({ now })],
  ])('counts requests in %s and resets after the window expires', async (_name, create) => {
    let now = 1_000_000;
    const storage = create(() => now);
    const rule = { window: 60, max: 3 };
    expect(await storage.consume('1.2.3.4|/sign-in/email-otp', rule)).toEqual({
      allowed: true,
      retryAfter: null,
    });
    expect(await storage.consume('1.2.3.4|/sign-in/email-otp', rule)).toEqual({
      allowed: true,
      retryAfter: null,
    });
    expect(await storage.consume('1.2.3.4|/sign-in/email-otp', rule)).toEqual({
      allowed: true,
      retryAfter: null,
    });
    const blocked = await storage.consume('1.2.3.4|/sign-in/email-otp', rule);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfter).toBe(60);

    // Advance clock past the 60s window.
    now += 61_000;
    expect(await storage.consume('1.2.3.4|/sign-in/email-otp', rule)).toEqual({
      allowed: true,
      retryAfter: null,
    });
  });

  it('keeps each count apart on our own server, and never more than its limit of them', async () => {
    let now = 0;
    const storage = createServerRateLimitStorage({ now: () => now, maxKeys: 3 });
    const rule = { window: 60, max: 1 };
    const allowed = async (key: string) => (await storage.consume(key, rule)).allowed;
    expect([await allowed('a'), await allowed('b'), await allowed('c')]).toEqual([
      true,
      true,
      true,
    ]);
    expect(await allowed('a')).toBe(false);
    expect(await allowed('d')).toBe(true); // full: only the oldest, a, was forgotten
    expect([await allowed('b'), await allowed('c'), await allowed('d')]).toEqual([
      false,
      false,
      false,
    ]);
    now = 30_000;
    expect(await storage.consume('d', rule)).toEqual({ allowed: false, retryAfter: 30 });
  });

  it('uses Upstash REST INCR/EXPIRE/TTL when UPSTASH_REDIS_REST_* are configured', async () => {
    const mem = createMemoryRedis();
    const commands: string[][] = [];
    const fakeFetch = async (_url: string, init?: RequestInit): Promise<Response> => {
      const args = JSON.parse(String(init?.body ?? '[]')) as string[];
      commands.push(args);
      const result = await mem.command(args);
      return new Response(JSON.stringify({ result }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const storage = createRateLimitStorage(
      {
        UPSTASH_REDIS_REST_URL: 'https://mumbai.upstash.io',
        UPSTASH_REDIS_REST_TOKEN: 'tok',
      },
      fakeFetch,
    );
    expect(
      await storage.consume('ip|/email-otp/send-verification-otp', { window: 60, max: 2 }),
    ).toEqual({
      allowed: true,
      retryAfter: null,
    });
    expect(
      await storage.consume('ip|/email-otp/send-verification-otp', { window: 60, max: 2 }),
    ).toEqual({
      allowed: true,
      retryAfter: null,
    });
    const third = await storage.consume('ip|/email-otp/send-verification-otp', {
      window: 60,
      max: 2,
    });
    expect(third).toEqual({ allowed: false, retryAfter: 60 });
    expect(commands.map((c) => c[0])).toEqual(['INCR', 'EXPIRE', 'INCR', 'INCR', 'TTL']);
    expect(createRedisRateLimitStorage(mem)).toBeDefined();
  });
});
