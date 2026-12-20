import { createClinicDbRouter, createDb } from '@clinic-os/db';
import {
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { createDbEntitlements } from '@clinic-os/dock-sdk/server';
import { createDockApi } from '@clinic-os/station/server';
import { Hono } from 'hono';
import type { DockEnv } from '@clinic-os/dock-sdk/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverDocks } from './docks.gen';

/*
 * hello-dock end to end against Postgres: the real registry, station mount, DB entitlements
 * (has_dock in the control plane) and RLS in the patient DB through the T-018 router (whose
 * freshness check carries the entitlement change over to the patient DB's mirror). Its route is
 * blocked without the entitlement, opens with it, and only ever shows the caller's clinic.
 */

const s = openStack();
const owner = s.patient;
const handle = createDb(CONTROL_APP_URL, { max: 2 });
const router = createClinicDbRouter({
  control: handle.db,
  defaultPatientDatabaseUrl: PATIENT_APP_URL,
  encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
});
let w: World;

function apiAs(ctx: { userId: string; clinicId: string }) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', ctx);
    await next();
  });
  app.route(
    '/',
    createDockApi({
      docks: serverDocks,
      entitlements: createDbEntitlements(handle.db),
      clinicDb: router,
    }),
  );
  return app;
}
const post = (title: string) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ title }),
});

beforeAll(async () => {
  w = await buildWorld(s);
  await owner`INSERT INTO dk_hello_dock_items (clinic_id, title) VALUES (${w.b.clinicId}, 'clinic b item')`;
});
afterAll(async () => {
  await Promise.all([s.end(), router.close(), handle.sql.end()]);
});

describe('hello-dock over the real database', () => {
  it('is blocked (403) without the entitlement and not listed in /api/docks', async () => {
    const api = apiAs({ userId: w.a.ownerId, clinicId: w.a.clinicId });
    expect((await api.request('/api/d/hello-dock')).status).toBe(403);
    expect((await api.request('/api/d/hello-dock/items', post('x'))).status).toBe(403);
    const { enabled } = (await (await api.request('/api/docks')).json()) as { enabled: string[] };
    // Only registered docks are listed: hello-dock is off; ambient-scribe (tier mvp, T-020) comes
    // with the test clinic's plan.
    expect(enabled).toEqual(['ambient-scribe']);
  });

  it('opens with an override; writes and reads only its own clinic; meters usage', async () => {
    await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                VALUES (${w.a.clinicId}, 'hello-dock', true, 'override')`;
    const api = apiAs({ userId: w.a.ownerId, clinicId: w.a.clinicId });
    expect((await api.request('/api/d/hello-dock')).status).toBe(200);
    expect((await api.request('/api/d/hello-dock/items', post('first'))).status).toBe(201);
    expect((await api.request('/api/d/hello-dock/items', post(''))).status).toBe(400);
    const { items } = (await (await api.request('/api/d/hello-dock/items')).json()) as {
      items: { title: string }[];
    };
    expect(items.map((i) => i.title)).toEqual(['first']);
    const [u] = await s.control`SELECT sum(used)::int AS n FROM usage_meters
                            WHERE clinic_id = ${w.a.clinicId} AND dock_id = 'hello-dock' AND meter_key = 'items_created'`;
    expect(u?.n).toBe(1);
  });

  it('Clinic B stays locked out even though Clinic A has the dock', async () => {
    const api = apiAs({ userId: w.b.ownerId, clinicId: w.b.clinicId });
    expect((await api.request('/api/d/hello-dock/items')).status).toBe(403);
  });

  it('a forged clinic context (user not a member) gets nothing', async () => {
    const api = apiAs({ userId: w.a.ownerId, clinicId: w.b.clinicId });
    expect((await api.request('/api/d/hello-dock')).status).toBe(403);
  });
});
