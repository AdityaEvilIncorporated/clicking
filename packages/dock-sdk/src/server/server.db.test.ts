import { randomUUID } from 'node:crypto';
import { createDb, withClinic } from '@clinic-os/db';
import {
  buildWorld,
  CONTROL_APP_URL,
  openStack,
  PATIENT_APP_URL,
  PATIENT_OUTBOX_URL,
  type World,
} from '@clinic-os/db/testing';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { meterPeriodStart } from '../entitlements';
import { baseManifest } from '../test-fixtures';
import { createDbEntitlements } from './db-entitlements';
import { collectSubscribers, createOutboxDispatcher, publish } from './outbox';

/*
 * dock-sdk against real Postgres: DB entitlements (has_dock + plan meter limits + usage), the
 * transactional publish as clinic_app, and the dispatcher as clinic_outbox.
 */

// D-024: entitlements and meters live in the control plane, events in the patient DB.
const s = openStack();
const ctl = s.control;
const owner = s.patient;
const outbox = s.outbox;
const control = createDb(CONTROL_APP_URL, { max: 2 });
const app = createDb(PATIENT_APP_URL, { max: 2 });
let w: World;
const asA = () => ({ userId: w.a.ownerId, clinicId: w.a.clinicId });
const asB = () => ({ userId: w.b.ownerId, clinicId: w.b.clinicId });

const encounterEvent = (clinicId: string, key = `enc-${randomUUID()}`) => ({
  clinic_id: clinicId,
  type: 'encounter.created' as const,
  idempotency_key: key,
  version: 1 as const,
  payload: {
    encounter_id: randomUUID(),
    patient_id: randomUUID(),
    doctor_id: null,
    token_number: 7,
  },
});

beforeAll(async () => {
  w = await buildWorld(s);
  // Other test files leave due events behind; mark them delivered so dispatch counts are exact.
  await owner`UPDATE event_outbox SET published_at = now() WHERE published_at IS NULL`;
});

afterAll(async () => {
  await Promise.all([s.end(), control.sql.end(), app.sql.end()]);
});

describe('createDbEntitlements', () => {
  const src = () => createDbEntitlements(control.db);
  const plan = (id: string) => ({
    ...baseManifest,
    id,
    meters: [{ key: 'consults', label: 'Consults', unit: 'consults' }],
  });

  it('enabled follows has_dock(): plan dock on, non-plan dock off, override on', async () => {
    const rq = await src().get(asA(), plan('reception-queue'));
    expect(rq).toMatchObject({
      enabled: true,
      source: 'plan',
      expires_at: null,
      clinic_id: w.a.clinicId,
    });
    expect((await src().get(asA(), plan('billing'))).enabled).toBe(false);
    expect(await src().get(asA(), plan('tv-board'))).toMatchObject({
      enabled: true,
      source: 'override',
    });
  });

  it('a trial override reports its expiry', async () => {
    await ctl`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, expires_at)
                VALUES (${w.a.clinicId}, 'analytics', true, 'trial', now() + interval '3 days')`;
    const e = await src().get(asA(), plan('analytics'));
    expect(e.enabled).toBe(true);
    expect(e.source).toBe('trial');
    expect(e.expires_at).not.toBeNull();
  });

  it('meter limits come from plan_docks.meter_limits; usage from this IST month', async () => {
    await ctl`UPDATE plan_docks SET meter_limits = ${ctl.json({ consults: 5 })}
                WHERE plan_id = ${w.planId} AND dock_id = 'ambient-scribe'`;
    try {
      await ctl`INSERT INTO usage_meters (clinic_id, dock_id, meter_key, period_start, used)
                  VALUES (${w.a.clinicId}, 'ambient-scribe', 'consults', ${meterPeriodStart()}, 2)
                  ON CONFLICT (clinic_id, dock_id, meter_key, period_start) DO UPDATE SET used = 2`;
      const e = await src().get(asA(), plan('ambient-scribe'));
      expect(e.meters).toEqual([{ key: 'consults', period: 'month', limit: 5, used: 2 }]);
      await src().recordUsage(asA(), 'ambient-scribe', 'consults', 2);
      expect((await src().get(asA(), plan('ambient-scribe'))).meters[0]?.used).toBe(4);
      // Clinic B's usage is its own.
      const [b] = await ctl`SELECT coalesce(sum(used), 0)::int AS n FROM usage_meters
                              WHERE clinic_id = ${w.b.clinicId} AND dock_id = 'ambient-scribe'
                                AND meter_key = 'consults' AND period_start = ${meterPeriodStart()}`;
      expect((await src().get(asB(), plan('ambient-scribe'))).meters[0]?.used).toBe(b?.n);
    } finally {
      await ctl`UPDATE plan_docks SET meter_limits = '{}'::jsonb
                  WHERE plan_id = ${w.planId} AND dock_id = 'ambient-scribe'`;
    }
  });

  it("a wrong clinic context sees nothing enabled (not another clinic's plan)", async () => {
    const e = await src().get(
      { userId: w.a.ownerId, clinicId: w.b.clinicId },
      plan('reception-queue'),
    );
    expect(e.enabled).toBe(false);
  });
});

describe('publish() as clinic_app', () => {
  it('stores a typed event with a jsonb object payload, once per idempotency key', async () => {
    const ev = encounterEvent(w.a.clinicId);
    expect(await withClinic(app.db, asA(), (tx) => publish(tx, ev))).toBe(true);
    expect(await withClinic(app.db, asA(), (tx) => publish(tx, ev))).toBe(false);
    const rows = await owner`SELECT jsonb_typeof(payload) AS t, payload->>'token_number' AS n
                             FROM event_outbox WHERE idempotency_key = ${ev.idempotency_key}`;
    expect(rows).toEqual([{ t: 'object', n: '7' }]);
  });

  it('rolls back with the producer transaction', async () => {
    const ev = encounterEvent(w.a.clinicId);
    await expect(
      withClinic(app.db, asA(), async (tx) => {
        await publish(tx, ev);
        throw new Error('producer failed');
      }),
    ).rejects.toThrow('producer failed');
    const rows =
      await owner`SELECT 1 FROM event_outbox WHERE idempotency_key = ${ev.idempotency_key}`;
    expect(rows).toHaveLength(0);
  });

  it('rejects PII fields in the payload and events for another clinic', async () => {
    const pii = {
      ...encounterEvent(w.a.clinicId),
      payload: { ...encounterEvent(w.a.clinicId).payload, patient_name: 'x' },
    };
    await expect(withClinic(app.db, asA(), (tx) => publish(tx, pii as never))).rejects.toThrow();
    const err = await withClinic(app.db, asA(), (tx) =>
      publish(tx, encounterEvent(w.b.clinicId)),
    ).catch((e: Error & { cause?: { code?: string } }) => e);
    expect((err as { cause?: { code?: string } }).cause?.code).toBe('42501');
  });
});

describe('outbox dispatcher as clinic_outbox', () => {
  const consumer = (id: string, consumes: ('encounter.created' | 'rx.approved')[]) => ({
    ...baseManifest,
    id,
    events: { emits: [], consumes },
  });

  it('delivers to consumers whose dock is on for the clinic, then marks the event published', async () => {
    const ev = encounterEvent(w.a.clinicId);
    await withClinic(app.db, asA(), (tx) => publish(tx, ev));
    const got: string[] = [];
    const subscribers = collectSubscribers([
      {
        manifest: consumer('reception-queue', ['encounter.created']),
        subscriptions: {
          'encounter.created': async (e) => void got.push(`rq:${e.idempotency_key}`),
        },
      },
      {
        manifest: consumer('billing', ['encounter.created']),
        subscriptions: {
          'encounter.created': async (e) => void got.push(`billing:${e.idempotency_key}`),
        },
      },
    ]);
    const res = await createOutboxDispatcher({ sql: outbox, subscribers }).runOnce();
    expect(res).toMatchObject({ published: res.claimed, failed: 0 });
    expect(got).toContain(`rq:${ev.idempotency_key}`);
    expect(got).not.toContain(`billing:${ev.idempotency_key}`); // billing is off for clinic A
    const [row] =
      await owner`SELECT published_at IS NOT NULL AS pub, attempts FROM event_outbox WHERE idempotency_key = ${ev.idempotency_key}`;
    expect(row).toEqual({ pub: true, attempts: 0 });
    expect((await createOutboxDispatcher({ sql: outbox, subscribers }).runOnce()).claimed).toBe(0);
  });

  it('a failing consumer backs off, records only an error tag, and stops after maxAttempts', async () => {
    const ev = encounterEvent(w.a.clinicId);
    await withClinic(app.db, asA(), (tx) => publish(tx, ev));
    const subscribers = collectSubscribers([
      {
        manifest: consumer('reception-queue', ['encounter.created']),
        subscriptions: {
          'encounter.created': async () => {
            throw new TypeError('Test Patient details must never be stored');
          },
        },
      },
    ]);
    const d = createOutboxDispatcher({
      sql: outbox,
      subscribers,
      maxAttempts: 2,
      backoffSeconds: () => 0,
    });
    expect(await d.runOnce()).toMatchObject({ claimed: 1, failed: 1 });
    const [r1] =
      await owner`SELECT attempts, last_error, published_at FROM event_outbox WHERE idempotency_key = ${ev.idempotency_key}`;
    expect(r1).toEqual({ attempts: 1, last_error: 'TypeError', published_at: null });
    expect(await d.runOnce()).toMatchObject({ claimed: 1, failed: 1 });
    expect((await d.runOnce()).claimed).toBe(0); // dead after 2 attempts
    // Default backoff pushes next_attempt_at into the future.
    const ev2 = encounterEvent(w.a.clinicId);
    await withClinic(app.db, asA(), (tx) => publish(tx, ev2));
    await createOutboxDispatcher({ sql: outbox, subscribers }).runOnce();
    const [r2] =
      await owner`SELECT next_attempt_at > now() AS later FROM event_outbox WHERE idempotency_key = ${ev2.idempotency_key}`;
    expect(r2?.later).toBe(true);
    await owner`UPDATE event_outbox SET published_at = now() WHERE idempotency_key IN (${ev.idempotency_key}, ${ev2.idempotency_key})`;
  });

  it('two dispatchers running at once never deliver the same event twice', async () => {
    const keys = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const ev = encounterEvent(w.b.clinicId);
        await withClinic(app.db, asB(), (tx) => publish(tx, ev));
        return ev.idempotency_key;
      }),
    );
    const seen: string[] = [];
    const subscribers = collectSubscribers([
      {
        manifest: consumer('reception-queue', ['encounter.created']),
        subscriptions: {
          'encounter.created': async (e) => {
            seen.push(e.idempotency_key);
            await new Promise((r) => setTimeout(r, 20));
          },
        },
      },
    ]);
    const second = postgres(PATIENT_OUTBOX_URL, { max: 2, onnotice: () => undefined });
    try {
      await Promise.all([
        createOutboxDispatcher({ sql: outbox, subscribers, batchSize: 3 }).runOnce(),
        createOutboxDispatcher({ sql: second, subscribers, batchSize: 3 }).runOnce(),
      ]);
      await createOutboxDispatcher({ sql: outbox, subscribers }).runOnce();
    } finally {
      await second.end();
    }
    const mine = seen.filter((k) => keys.includes(k));
    expect(mine.sort()).toEqual([...keys].sort());
    expect(new Set(mine).size).toBe(mine.length);
  });
});
