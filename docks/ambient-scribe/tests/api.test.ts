import { createDockRouter, createStaticEntitlements } from '@clinic-os/dock-sdk/server';
import type { DockEnv } from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { api } from '../api';

const ctx = {
  userId: '00000000-0000-4000-8000-00000000f001',
  clinicId: '00000000-0000-4000-8000-00000000f0c1',
};

function appWith(enabled: string[], signedIn = true) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    if (signedIn) c.set('clinic', ctx);
    await next();
  });
  app.route('/api/d/ambient-scribe', createDockRouter(api, createStaticEntitlements({ enabled })));
  return app;
}

describe('ambient-scribe api', () => {
  it('is blocked (403) for a clinic without the dock', async () => {
    const res = await appWith([]).request('/api/d/ambient-scribe');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'dock_not_enabled', dock: 'ambient-scribe' });
  });

  it('is 401 without a signed-in clinic', async () => {
    expect((await appWith(['ambient-scribe'], false).request('/api/d/ambient-scribe')).status).toBe(401);
  });

  it('answers when the dock is enabled', async () => {
    const res = await appWith(['ambient-scribe']).request('/api/d/ambient-scribe');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ dock: 'ambient-scribe', ok: true });
  });
});
