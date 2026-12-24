import { createDb, readTogether } from '@clinic-os/db/client';
import { buildWorld, CONTROL_APP_URL, openStack, type World } from '@clinic-os/db/testing';
import { createDbEntitlements, defineManifest, meterPeriodStart } from '@clinic-os/dock-sdk/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCallEntitlements, entitlementsQuery, toEntitlements } from './entitlements';

/* The one query for a call's features (T-117) must answer exactly as createDbEntitlements does. */
const s = openStack();
const control = createDb(CONTROL_APP_URL, { max: 2 });
let w: World;

const manifest = (id: string, meters: string[] = []) =>
  defineManifest({
    id,
    name: id,
    version: '1.0.0',
    tier: 'v1',
    description: 'A made-up dock for this test.',
    routes: [],
    sidebar: [],
    slots: [],
    capabilities: { provides: [], requires: [] },
    events: { emits: [], consumes: [] },
    tables: [],
    meters: meters.map((key) => ({ key, label: key, unit: 'pieces' })),
  });
const manifests = [
  manifest('ambient-scribe', ['consults', 'audio_chunks']),
  manifest('tv-board'),
  manifest('billing'),
  manifest('reception-queue'),
  manifest('hello-dock'),
  manifest('no-such-dock', ['anything']),
];

async function readAhead(ctx: { userId: string; clinicId: string }) {
  const [rows] = await readTogether(control.db, ctx, [
    entitlementsQuery(
      ctx.clinicId,
      manifests.map((m) => m.id),
    ),
  ]);
  return toEntitlements(ctx.clinicId, manifests, rows ?? []);
}

beforeAll(async () => {
  w = await buildWorld(s);
  const id = w.a.clinicId;
  await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, expires_at) VALUES
    (${id}, 'hello-dock', true, 'trial', now() + interval '3 days'),
    (${id}, 'billing', true, 'trial', now() - interval '1 day'),
    (${id}, 'reception-queue', false, 'override', NULL)`;
  await s.control`INSERT INTO usage_meters (clinic_id, dock_id, meter_key, period_start, used)
    VALUES (${id}, 'ambient-scribe', 'audio_chunks', ${meterPeriodStart()}, 41),
           (${id}, 'ambient-scribe', 'audio_chunks', '2020-01-01', 7)`;
});
afterAll(() => Promise.all([s.end(), control.sql.end()]));

describe('features and usage in one query', () => {
  it('gives the same answer as the feature-by-feature source, for members and strangers', async () => {
    const source = createDbEntitlements(control.db);
    for (const ctx of [
      { userId: w.a.doctorId, clinicId: w.a.clinicId },
      { userId: w.b.doctorId, clinicId: w.b.clinicId },
      { userId: w.b.doctorId, clinicId: w.a.clinicId },
      { userId: w.outsiderId, clinicId: w.a.clinicId },
    ]) {
      const together = await readAhead(ctx);
      for (const m of manifests) {
        expect(together.get(m.id), m.id).toEqual(await source.get(ctx, m));
      }
    }
    const mine = await readAhead({ userId: w.a.doctorId, clinicId: w.a.clinicId });
    expect(mine.get('ambient-scribe')?.meters.find((m) => m.key === 'audio_chunks')?.used).toBe(41);
    expect(mine.get('hello-dock')).toMatchObject({ enabled: true, source: 'trial' });
    expect(mine.get('billing')?.enabled).toBe(false);
    const foreign = await readAhead({ userId: w.b.doctorId, clinicId: w.a.clinicId });
    expect([...foreign.values()].some((e) => e.enabled)).toBe(false);
  });

  it('uses what was read ahead only for that person and clinic', async () => {
    const [scribe] = manifests;
    if (!scribe) throw new Error('no manifest');
    const ctx = { userId: w.a.doctorId, clinicId: w.a.clinicId };
    const source = createCallEntitlements(control.db, {
      ...ctx,
      clinicName: 'Read with the session',
      entitlements: await readAhead(ctx),
    });
    const theirs = { userId: w.b.doctorId, clinicId: w.a.clinicId };
    expect((await source.get(ctx, scribe)).enabled).toBe(true);
    expect(source.clinicName?.(ctx)).toBe('Read with the session');
    expect(source.clinicName?.(theirs)).toBeNull();
    expect((await source.get(theirs, scribe)).enabled).toBe(false);
    expect(source.clinicName?.(theirs)).toBeNull();
  });

  it('counts usage for the own clinic only', async () => {
    const source = createCallEntitlements(control.db);
    const used = async () => {
      const [r] = await s.control`SELECT used FROM usage_meters
        WHERE clinic_id = ${w.a.clinicId} AND meter_key = 'audio_chunks'
          AND period_start = ${meterPeriodStart()}`;
      return Number(r?.used);
    };
    const before = await used();
    const add = (userId: string) =>
      source.recordUsage({ userId, clinicId: w.a.clinicId }, 'ambient-scribe', 'audio_chunks', 2);
    await Promise.all([add(w.a.doctorId), add(w.a.doctorId)]);
    expect(await used()).toBe(before + 4);
    await expect(add(w.b.doctorId)).rejects.toThrow();
    expect(await used()).toBe(before + 4);
  });
});
