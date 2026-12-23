import {
  createMemoryRealtime,
  parseSseStream,
  type RealtimeMessage,
} from '@clinic-os/station/realtime';
import { describe, expect, it } from 'vitest';
import defaultApp, { app, createApp } from './index';

// Extra route tests for the api hello Worker (T-002 sub-job).

describe('api routes', () => {
  it('default export is the Worker module: the Hono app fetch plus the cron handler', () => {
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

  it('GET /api/realtime/stream requires authentication', async () => {
    const res = await app.request('/api/realtime/stream');
    expect(res.status).toBe(401);
  });

  it('GET /api/realtime/stream streams live events and replays via Last-Event-ID', async () => {
    const clinicId = '11111111-1111-4111-8111-111111111111';
    const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const realtime = createMemoryRealtime();
    const api = createApp({
      realtime,
      auth: async (c, next) => {
        c.set('clinic', { userId, clinicId });
        await next();
      },
    });

    const ac1 = new AbortController();
    const res1 = await api.fetch(
      new Request('http://localhost/api/realtime/stream', { signal: ac1.signal }),
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get('content-type')).toContain('text/event-stream');

    const stream1 = parseSseStream(res1.body as ReadableStream<Uint8Array>, ac1.signal);
    const ev1 = await realtime.publish(clinicId, {
      type: 'encounter.created',
      payload: { token_number: 1 },
    });
    const first = await stream1.next();
    ac1.abort();
    expect(first.value?.id).toBe(ev1.id);

    // Publish while disconnected, then reconnect with Last-Event-ID
    const ev2 = await realtime.publish(clinicId, {
      type: 'rx.approved',
      payload: { token_number: 1 },
    });
    const ac2 = new AbortController();
    const res2 = await api.fetch(
      new Request('http://localhost/api/realtime/stream', {
        headers: { 'last-event-id': ev1.id },
        signal: ac2.signal,
      }),
    );
    const got: RealtimeMessage[] = [];
    for await (const m of parseSseStream(res2.body as ReadableStream<Uint8Array>, ac2.signal)) {
      got.push(m);
      if (got.length === 1) ac2.abort();
    }
    expect(got.map((m) => m.eventId)).toEqual([ev2.eventId]);
  });
});
