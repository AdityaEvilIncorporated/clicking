import { createClinicDbRouter, createDb } from '@clinic-os/db';
import {
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import {
  createDbEntitlements,
  createStaticEntitlements,
  defineDockApi,
  defineManifest,
  defineSettings,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import { DEFAULT_SNAPSHOT, IntegrationRegistry } from '@clinic-os/station/integrations';
import { createDockApi } from '@clinic-os/station/server';
import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from './index';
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
    expect(enabled).not.toContain('hello-dock'); // only registered docks are listed; hello-dock is off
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

  it('mounts clinic-scoped Postgres object storage for docks via createApp (T-033)', async () => {
    const probeManifest = defineManifest({
      id: 'pg-storage-probe',
      name: 'PG Storage Probe',
      version: '0.1.0',
      tier: 'shell',
      description: 'Proves createApp mounts Postgres storage on c.var.storage.',
      routes: [],
      sidebar: [],
      slots: [],
      capabilities: { provides: [], requires: [] },
      events: { emits: [], consumes: [] },
      tables: [],
      meters: [],
    });
    const probeDock = {
      manifest: probeManifest,
      settings: defineSettings(z.object({})),
      api: defineDockApi(probeManifest, (r) => {
        r.post('/roundtrip', async (c) => {
          const st = c.get('storage');
          if (!st) return c.json({ ok: false }, 503);
          const key = `clinics/${w.a.clinicId}/audio/probe.txt`;
          await st.put(key, 'SYNTHPROBE', { contentType: 'text/plain' });
          const got = await st.get(key);
          await st.delete(key);
          return c.json({
            kind: st.kind,
            text: got ? new TextDecoder().decode(got.body) : null,
          });
        });
      }),
    };
    const app = createApp({
      docks: [...serverDocks, probeDock],
      entitlements: createStaticEntitlements({ enabled: ['pg-storage-probe'] }),
      databases: {
        controlUrl: CONTROL_APP_URL,
        defaultPatientUrl: PATIENT_APP_URL,
        encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
      },
      auth: async (c, next) => {
        c.set('clinic', { userId: w.a.ownerId, clinicId: w.a.clinicId });
        c.set('role', 'owner');
        await next();
      },
    });
    const res = await app.request('/api/d/pg-storage-probe/roundtrip', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: 'postgres', text: 'SYNTHPROBE' });
  });

  it('records a visit through createApp with files in Postgres: scribe gate, one connection (T-112)', async () => {
    const setLive = async (live: boolean) => {
      const [run] = await s.control`
        INSERT INTO scribe_eval_runs (clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn,
                                      predicted_rows, hallucinated_rows, pipeline_version, report_sha256)
        VALUES (${w.a.clinicId}, 'owner_clips', 'vertex', 'vertex_mumbai', 30, 60, 1, 2, 61, 0, 'test',
                ${'0'.repeat(64)})
        RETURNING id`;
      await s.control`UPDATE clinic_scribe_settings SET live = ${live}, eval_run_id = ${run?.id as string}
                       WHERE clinic_id = ${w.a.clinicId}`;
    };
    // Fixed settings: other tests leave a live AI provider configured in the control plane.
    const registry = new IntegrationRegistry({ ttlMs: 60_000 });
    await registry.getSnapshot(() => Promise.resolve(DEFAULT_SNAPSHOT));
    const app = createApp({
      integrationRegistry: registry,
      databases: {
        controlUrl: CONTROL_APP_URL,
        defaultPatientUrl: PATIENT_APP_URL,
        encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
      },
      auth: async (c, next) => {
        c.set('clinic', { userId: w.a.doctorId, clinicId: w.a.clinicId });
        c.set('role', 'doctor');
        await next();
      },
    });
    const session = randomUUID();
    const base = `/api/d/ambient-scribe/encounters/${w.a.encounterId}`;
    const chunk = () =>
      app.request(`${base}/chunks`, {
        method: 'POST',
        headers: {
          'content-type': 'audio/webm',
          'x-scribe-session': session,
          'x-scribe-seq': '0',
        },
        body: new TextEncoder().encode('SYNTHAUDIO'),
      });
    await setLive(false);
    const off = await chunk();
    expect(off.status).toBe(403);
    expect(await off.json()).toEqual({ error: 'scribe_not_live' });

    await setLive(true);
    expect((await chunk()).status).toBe(201);
    const audio = () =>
      owner`SELECT key FROM storage_transient WHERE split_part(key, '/', 3) = ${session}`;
    expect(await audio()).toHaveLength(1);
    const res = await app.request(`${base}/finish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: session, seqs: [0] }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ wiped: true });
    expect(await audio()).toHaveLength(0);
  });
});
