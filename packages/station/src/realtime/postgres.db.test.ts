import { randomUUID } from 'node:crypto';
import { createDb, withClinic } from '@clinic-os/db/client';
import { buildWorld, openStack, PATIENT_APP_URL, type World } from '@clinic-os/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbOutboxStore, createPostgresRealtime, type RealtimeMessage } from './index';

/*
 * D-031 Postgres-polled realtime fallback against real Postgres 16 `event_outbox` with RLS
 * (`clinic_app` via `withClinic`).
 */
const s = openStack();
const app = createDb(PATIENT_APP_URL, { max: 2 });
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
});

afterAll(async () => {
  await Promise.all([s.end(), app.sql.end()]);
});

async function takeMessages(
  iter: AsyncIterable<RealtimeMessage>,
  count: number,
  timeoutMs = 3000,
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

describe('Postgres outbox realtime fallback (RLS + reconnect)', () => {
  it('streams clinic-scoped outbox events and replays missed events via Last-Event-ID', async () => {
    const storeA = createDbOutboxStore((clinicId, fn) =>
      withClinic(app.db, { userId: w.a.ownerId, clinicId }, fn),
    );
    const storeB = createDbOutboxStore((clinicId, fn) =>
      withClinic(app.db, { userId: w.b.ownerId, clinicId }, fn),
    );
    const brokerA = createPostgresRealtime({ store: storeA, pollIntervalMs: 25 });
    const brokerB = createPostgresRealtime({ store: storeB, pollIntervalMs: 25 });

    const ac1 = new AbortController();
    const subA = await brokerA.subscribe(w.a.clinicId, { signal: ac1.signal });
    const reading1 = takeMessages(subA, 1);

    // Clinic B publishes first — Clinic A must never see it.
    await brokerB.publish(w.b.clinicId, {
      type: 'encounter.created',
      payload: { encounter_id: randomUUID(), token_number: 99 },
    });
    const ev1 = await brokerA.publish(w.a.clinicId, {
      type: 'encounter.created',
      payload: { encounter_id: randomUUID(), token_number: 1 },
    });

    const [got1] = await reading1;
    ac1.abort();
    expect(got1?.eventId).toBe(ev1.eventId);
    expect(got1?.clinicId).toBe(w.a.clinicId);

    // Offline gap: Clinic A publishes while disconnected, then reconnects with Last-Event-ID.
    const ev2 = await brokerA.publish(w.a.clinicId, {
      type: 'rx.approved',
      payload: { prescription_id: randomUUID() },
    });
    const ac2 = new AbortController();
    const subA2 = await brokerA.subscribe(w.a.clinicId, {
      lastEventId: ev1.id,
      signal: ac2.signal,
    });
    const replayed = await takeMessages(subA2, 1);
    ac2.abort();

    expect(replayed.map((m) => m.eventId)).toEqual([ev2.eventId]);
  });
});
