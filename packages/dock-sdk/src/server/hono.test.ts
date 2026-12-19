import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { baseManifest } from '../test-fixtures';
import { createStaticEntitlements } from '../entitlements';
import { checkMeter, createDockRouter, defineDockApi, type DockEnv } from './hono';
import { collectSubscribers } from './outbox';

const ctx = {
  userId: '00000000-0000-4000-8000-00000000d001',
  clinicId: '00000000-0000-4000-8000-00000000d0c1',
};

function mount(enabled: string[], limit: number | null = null) {
  const src = createStaticEntitlements({ enabled, limits: { 'demo-dock': { pings: limit } } });
  const api = defineDockApi(baseManifest, (r) => {
    r.get('/', (c) => c.json({ ok: true, source: c.get('entitlement')?.source }));
    r.post('/ping', checkMeter(baseManifest, 'pings'), (c) => c.json({ ok: true }, 201));
    r.post('/fail', checkMeter(baseManifest, 'pings'), (c) => c.json({ error: 'nope' }, 400));
  });
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    if (c.req.header('x-test-signed-in') !== 'no') c.set('clinic', ctx);
    await next();
  });
  app.route('/api/d/demo-dock', createDockRouter(api, src));
  return { app, src };
}

describe('requireDock()', () => {
  it('403 without the dock, 401 without a clinic, 200 with it', async () => {
    expect((await mount([]).app.request('/api/d/demo-dock')).status).toBe(403);
    const { app } = mount(['demo-dock']);
    expect((await app.request('/api/d/demo-dock', { headers: { 'x-test-signed-in': 'no' } })).status).toBe(401);
    const res = await app.request('/api/d/demo-dock');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, source: 'override' });
  });

  it('blocks unknown sub-paths of a disabled dock before routing', async () => {
    expect((await mount([]).app.request('/api/d/demo-dock/anything')).status).toBe(403);
  });
});

describe('checkMeter()', () => {
  it('records usage only on success and returns 429 once the limit is used', async () => {
    const { app, src } = mount(['demo-dock'], 2);
    expect((await app.request('/api/d/demo-dock/fail', { method: 'POST' })).status).toBe(400);
    expect([...src.usage.values()]).toEqual([]);
    expect((await app.request('/api/d/demo-dock/ping', { method: 'POST' })).status).toBe(201);
    expect((await app.request('/api/d/demo-dock/ping', { method: 'POST' })).status).toBe(201);
    const res = await app.request('/api/d/demo-dock/ping', { method: 'POST' });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'meter_exhausted', dock: 'demo-dock', meter: 'pings' });
    expect([...src.usage.values()]).toEqual([2]);
  });

  it('refuses a meter the manifest does not declare (at build time)', () => {
    expect(() => checkMeter(baseManifest, 'nope')).toThrow(/not declared/);
  });
});

describe('collectSubscribers()', () => {
  it('accepts declared event types and rejects undeclared ones', () => {
    const handler = async () => undefined;
    expect(collectSubscribers([{ manifest: baseManifest, subscriptions: { 'rx.approved': handler } }])).toEqual([
      { dockId: 'demo-dock', type: 'rx.approved', handler },
    ]);
    expect(() =>
      collectSubscribers([{ manifest: baseManifest, subscriptions: { 'invoice.paid': handler } }]),
    ).toThrow(/events\.consumes/);
  });
});
