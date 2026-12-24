import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { RealtimeMessage } from './broker';
import { createDurableObjectRealtime, type SqlStorageLike } from './durable-object';
import { createLocalHubNamespace } from './local-hub';
import { parseSseStream } from './sse';

const CLINIC_A = '10000000-0000-4000-8000-00000000000a';
const CLINIC_B = '10000000-0000-4000-8000-00000000000b';

const openStore = (): SqlStorageLike => {
  const db = new DatabaseSync(':memory:');
  return { exec: <T>(q: string, ...b: never[]) => db.prepare(q).all(...b) as T[] };
};
const start = (now: number) =>
  createDurableObjectRealtime(createLocalHubNamespace({ openStore, now: () => now }));
const event = (n: number) => ({ type: 'encounter.created', payload: { n } });

/** The first `count` messages that a browser gets on a new connection. */
async function read(
  broker: ReturnType<typeof start>,
  clinicId: string,
  count: number,
  lastEventId: string | null,
  during: () => Promise<unknown> = () => Promise.resolve(),
): Promise<RealtimeMessage[]> {
  const stop = new AbortController();
  const res = await broker.streamResponse?.(clinicId, { lastEventId, heartbeatMs: 0 });
  await during();
  const out: RealtimeMessage[] = [];
  for await (const m of parseSseStream(res?.body as ReadableStream<Uint8Array>, stop.signal)) {
    out.push(m);
    if (out.length === count) break;
  }
  stop.abort();
  return out;
}

describe('local realtime hub (T-118)', () => {
  it('delivers live, replays what a short disconnect missed, and keeps clinics apart', async () => {
    const broker = start(1_000_000);
    const [live] = await read(broker, CLINIC_A, 1, null, async () => {
      await broker.publish(CLINIC_B, event(9));
      await broker.publish(CLINIC_A, event(1));
    });
    expect(live).toMatchObject({ clinicId: CLINIC_A, payload: { n: 1 } });
    await broker.publish(CLINIC_A, event(2));
    const [missed] = await read(broker, CLINIC_A, 1, live?.id ?? null);
    expect(missed).toMatchObject({ type: 'encounter.created', payload: { n: 2 } });
  });

  it('tells a browser from before a restart to load again, then goes on live', async () => {
    const before = await start(1_000_000).publish(CLINIC_A, event(1));
    const restarted = start(1_000_500);
    const got = await read(restarted, CLINIC_A, 2, before.id, () =>
      restarted.publish(CLINIC_A, event(2)),
    );
    expect(got.map((m) => m.type)).toEqual(['realtime.resync', 'encounter.created']);
    // A browser that connected after the restart misses nothing and reloads nothing.
    const again = await read(restarted, CLINIC_A, 1, got[1]?.id ?? null, () =>
      restarted.publish(CLINIC_A, event(3)),
    );
    expect(again[0]).toMatchObject({ payload: { n: 3 } });
  });
});
