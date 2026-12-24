import {
  createStaticEntitlements,
  defineDockApi,
  defineManifest,
  defineSettings,
  type DockServerModule,
} from '@clinic-os/dock-sdk/server';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createMemoryStorage } from './storage';
import { createDockApi } from './server';

const manifest = defineManifest({
  id: 'station-test',
  name: 'Station test',
  version: '0.0.1',
  tier: 'shell',
  description: 'Test dock',
  routes: [],
  sidebar: [],
  slots: [],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: [],
  meters: [],
});
const dock: DockServerModule = {
  manifest,
  settings: defineSettings(z.object({})),
  api: defineDockApi(manifest, (r) => {
    r.get('/', (c) => c.json({ ok: true }));
  }),
};
const entitlements = createStaticEntitlements({ enabled: ['station-test'] });

describe('createDockApi', () => {
  it('refuses a dock registered twice', () => {
    expect(() => createDockApi({ docks: [dock, dock], entitlements })).toThrow(/twice/);
  });

  it('GET /api/docks needs a clinic context', async () => {
    const app = createDockApi({ docks: [dock], entitlements });
    expect((await app.request('/api/docks')).status).toBe(401);
    expect((await app.request('/api/d/station-test')).status).toBe(401);
  });

  it('forwards storage, resolveAiProvider and scribeLive to dock handlers', async () => {
    const portManifest = defineManifest({
      ...manifest,
      id: 'station-ports',
    });
    const portDock: DockServerModule = {
      manifest: portManifest,
      settings: defineSettings(z.object({})),
      api: defineDockApi(portManifest, async (r) => {
        r.get('/check', async (c) => {
          const st = c.get('storage');
          const ai = await c.get('resolveAiProvider')?.();
          const live = await c.get('scribeLive')?.();
          return c.json({ storageKind: st?.kind ?? null, aiId: ai?.id ?? null, live });
        });
      }),
    };
    const app = new (await import('hono')).Hono<import('@clinic-os/dock-sdk/server').DockEnv>();
    app.use('*', async (c, next) => {
      c.set('clinic', {
        clinicId: '00000000-0000-4000-8000-0000000000a1',
        userId: '00000000-0000-4000-8000-00000000a0a1',
      });
      await next();
    });
    app.route(
      '/',
      createDockApi({
        docks: [portDock],
        entitlements: createStaticEntitlements({ enabled: ['station-ports'] }),
        storage: createMemoryStorage(),
        scribeLive: () => Promise.resolve(true),
        resolveAiProvider: () =>
          Promise.resolve({
            id: 'mock',
            network: false,
            transcribe: () => Promise.resolve({ text: '' }),
            extract: () =>
              Promise.resolve({
                chief_complaints: [],
                diagnosis: [],
                investigations: [],
                advice: [],
                prior_meds_mentioned_not_prescribed: [],
                follow_up: null,
                audio_quality: null,
                medications: [],
              }),
          }),
      }),
    );

    const res = await app.request('/api/d/station-ports/check');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ storageKind: 'memory', aiId: 'mock', live: true });
  });
});
