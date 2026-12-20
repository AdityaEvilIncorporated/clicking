import { createDockRouter, createStaticEntitlements, type DockEnv } from '@clinic-os/dock-sdk/server';
import { createMemoryStorage, type ObjectStorage } from '@clinic-os/station/storage';
import { Hono } from 'hono';
import { createAmbientScribeApi } from './index';
import { createStubExtractor } from './extraction';
import { createMemoryScribeStore, type MemoryScribeStore } from './repo';

/**
 * The dock's real routes on memory storage + memory repo, signed in as one synthetic clinic.
 * For e2e (served behind Playwright's page.route) and local demos. Never used by the Worker.
 */
export function createInMemoryScribeServer(opts: { clinicId: string; userId: string; encounterIds: string[] }): {
  fetch: (path: string, init: RequestInit) => Promise<Response>;
  storage: ObjectStorage;
  store: MemoryScribeStore;
} {
  const storage = createMemoryStorage();
  const store = createMemoryScribeStore();
  for (const e of opts.encounterIds) store.encounters.add(`${opts.clinicId}/${e}`);
  const api = createAmbientScribeApi({
    storage: () => storage,
    repo: () => store.forRequest({ clinicId: opts.clinicId, userId: opts.userId }),
    extractor: () => createStubExtractor({ AI_MODE: 'mock' }),
    now: () => Date.now(),
  });
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId: opts.clinicId, userId: opts.userId });
    await next();
  });
  app.route('/api/d/ambient-scribe', createDockRouter(api, createStaticEntitlements({ enabled: ['ambient-scribe'] })));
  return { fetch: async (path, init) => app.request(path, init), storage, store };
}
