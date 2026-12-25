import {
  createDockRouter,
  createStaticEntitlements,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import { MockProvider } from '@clinic-os/station/ai';
import { createMemoryStorage, type ObjectStorage } from '@clinic-os/station/storage';
import { Hono } from 'hono';
import { createAmbientScribeApi } from './index';
import { createScribeExtractor } from './extraction';
import { createRecordingKeys } from './recording-keys';
import { createMemoryScribeStore, type MemoryScribeStore } from './repo';

/**
 * The dock's real routes on memory storage + memory repo, signed in as one synthetic clinic's
 * doctor, with the scribe gate on and voice consent granted (change `store.consents` to withdraw).
 * For e2e (served behind Playwright's page.route) and local demos. Never used by the Worker.
 */
export function createInMemoryScribeServer(opts: {
  clinicId: string;
  userId: string;
  encounterIds: string[];
}): {
  fetch: (path: string, init: RequestInit) => Promise<Response>;
  storage: ObjectStorage;
  store: MemoryScribeStore;
} {
  const storage = createMemoryStorage();
  const store = createMemoryScribeStore();
  for (const e of opts.encounterIds) {
    store.encounters.add(`${opts.clinicId}/${e}`);
    store.consents.set(`${opts.clinicId}/${e}`, { granted: true, noticeVersion: '2026-12-v1' });
  }
  const repo = store.forRequest({ clinicId: opts.clinicId, userId: opts.userId });
  const api = createAmbientScribeApi({
    storage: () => storage,
    repo: () => repo,
    extractor: () =>
      createScribeExtractor({
        resolveProvider: () => new MockProvider(),
        repo,
      }),
    scribeLive: () => Promise.resolve(true),
    now: () => Date.now(),
    keys: createRecordingKeys(),
  });
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId: opts.clinicId, userId: opts.userId });
    c.set('role', 'doctor');
    await next();
  });
  app.route(
    '/api/d/ambient-scribe',
    createDockRouter(api, createStaticEntitlements({ enabled: ['ambient-scribe'] })),
  );
  return { fetch: async (path, init) => app.request(path, init), storage, store };
}
