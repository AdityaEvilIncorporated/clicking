import { describe, expect, it } from 'vitest';
import defaultApp, { app } from './index';

// Extra route tests for the api hello Worker (T-002 sub-job).

describe('api routes', () => {
  it('default export is the Worker module: the Hono app's fetch plus the cron handler', () => {
    expect(defaultApp.fetch).toBe(app.fetch);
    expect(typeof defaultApp.scheduled).toBe('function');
  });

  it('GET / returns the full hello payload as JSON', async () => {
    const res = await app.request('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await res.json()).toEqual({ ok: true, service: 'api', message: 'Hello from api' });
  });

  it('GET /health returns exactly { ok: true }', async () => {
    const res = await app.request('/health');
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('HEAD /health succeeds with no body', async () => {
    const res = await app.request('/health', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it('unknown paths return 404', async () => {
    const res = await app.request('/does-not-exist');
    expect(res.status).toBe(404);
  });

  it('POST to a GET-only route is not handled', async () => {
    const res = await app.request('/health', { method: 'POST' });
    expect(res.status).toBe(404);
  });

  it('works with a full Request object and query string', async () => {
    const res = await app.fetch(new Request('http://localhost/health?probe=1'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});
