import {
  createDockRouter,
  createStaticEntitlements,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { serverDocks } from './docks.gen';

/*
 * T-123: with every feature off, the API refuses every route of every dock, except the few that
 * read old records. A new route is refused until somebody adds it to `readableWhenOff` and here.
 */
const READABLE = [
  'GET billing /invoices/:id/receipt',
  'GET billing /patients/:id/invoices',
  'GET lab-lite /orders/:id',
  'GET lab-lite /orders/:id/files/:fileId',
  'GET lab-lite /patients/:id/orders',
  'GET vitals-panel /patients/:patientId/entries',
];
const ID = '00000000-0000-4000-8000-0000000000aa';

const routes = serverDocks.flatMap(({ manifest, api }) => {
  if (!api) return [];
  const own = new Hono<DockEnv>();
  api.build(own);
  const seen = new Set(own.routes.map((r) => `${r.method} ${r.path}`));
  return [...seen].map((r) => {
    const [method = '', path = ''] = r.split(' ');
    return { dock: manifest.id, method: method === 'ALL' ? 'POST' : method, path, api };
  });
});

describe('every feature off (T-123)', () => {
  it('refuses every route but the listed ones', async () => {
    expect(routes.length).toBeGreaterThan(60);
    const answered: string[] = [];
    for (const { dock, method, path, api } of routes) {
      const app = new Hono<DockEnv>();
      // Past the gate there is no database here, so an allowed route fails with 500.
      app.onError((_err, c) => c.json({ error: 'past_the_gate' }, 500));
      app.use('*', async (c, next) => {
        c.set('clinic', { userId: ID, clinicId: ID });
        c.set('role', 'owner');
        await next();
      });
      app.route(`/api/d/${dock}`, createDockRouter(api, createStaticEntitlements({ enabled: [] })));
      const url = `/api/d/${dock}${path.replace(/:\w+(\{[^}]*\})?/g, ID).replace(/\*/g, 'x')}`;
      const res = await app.request(url, { method });
      const body = (await res.json()) as { error?: string };
      if (res.status !== 403 || body.error !== 'dock_not_enabled') {
        answered.push(`${method} ${dock} ${path}`);
      }
    }
    expect(answered.sort()).toEqual(READABLE);
  });

  it('lists only routes that exist', () => {
    const listed = serverDocks.flatMap((d) =>
      (d.api?.readableWhenOff ?? []).map((p) => `GET ${d.manifest.id} ${p}`),
    );
    expect(listed.sort()).toEqual(READABLE);
  });
});
