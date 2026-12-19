import {
  createStaticEntitlements,
  defineDockApi,
  defineManifest,
  defineSettings,
  type DockServerModule,
} from '@clinic-os/dock-sdk/server';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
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
});
