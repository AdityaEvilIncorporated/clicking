import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createStaticEntitlements } from '@clinic-os/dock-sdk/server';
import { createMemoryRateLimitStorage } from '@clinic-os/station/realtime';
import { createDockApi } from '@clinic-os/station/server';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error -- a deploy script in plain JavaScript, without types
import { SERVER_PROXY } from '../../../infra/deploy/pages-site.mjs';
import { serverDocks } from './docks.gen';
import { createApp } from './index';
import { createNodeHandler } from './node-http';
import {
  answerHeaders,
  BODY_LIMITS,
  DEFAULT_BODY_LIMIT,
  dropForgedAddresses,
  limitBodies,
  OPEN_ROUTES,
  overLimit,
  sameSiteOnly,
  signInLimits,
  visitorAddress,
} from './web-protection';

const SITE = 'https://app.soma.test';
const OTHERS = ['https://admin.soma.test', 'https://evil.test', 'http://app.soma.test', 'null'];
const ID = '00000000-0000-4000-8000-000000000001';

const entitlements = createStaticEntitlements({ enabled: serverDocks.map((d) => d.manifest.id) });
const api = createApp({ entitlements });

/** An app with the protections and one route that says what reached it. */
function guarded(appEnv = 'production') {
  const seen: string[] = [];
  const app = new Hono();
  app.use('*', answerHeaders());
  app.use(
    '/api/*',
    dropForgedAddresses(),
    sameSiteOnly(() => appEnv),
    limitBodies(),
  );
  app.all('/api/*', async (c) => {
    seen.push(c.req.method === 'GET' ? '' : await c.req.text());
    return c.json({ address: visitorAddress(c) }, 200, { server: 'x', 'x-powered-by': 'x' });
  });
  return { app, seen };
}

describe('routes that work without signing in', () => {
  const key = (r: { method: string; path: string }) => `${r.method} ${r.path}`;
  const open = new Set(OPEN_ROUTES.map(key));
  // The API's own routes, and those of every dock, which it adds per call.
  const all = [...api.routes, ...createDockApi({ docks: serverDocks, entitlements }).routes];
  const routes = [...new Map(all.map((r) => [key(r), r])).values()];

  it('every route is on the list or asks for a session', async () => {
    const answers: string[] = [];
    // `ALL` is middleware, except in the catch-all, which hands over to the docks' routes above.
    for (const r of routes.filter((x) => x.method !== 'ALL' && !open.has(key(x)))) {
      const path = r.path.replace(/:\w+(\{[^}]*\})?/g, ID);
      const body = ['GET', 'DELETE'].includes(r.method) ? {} : { body: '{}' };
      const headers = { 'content-type': 'application/json' };
      const res = await api.request(path, { method: r.method, headers, ...body });
      if (res.status !== 401) answers.push(`${key(r)} answers ${String(res.status)}`);
    }
    expect(answers).toEqual([]);
    expect(routes.length).toBeGreaterThan(200);
  });

  it('the list names only routes that exist, each with a limit or a reason', () => {
    const real = new Set(routes.map(key));
    for (const r of OPEN_ROUTES) {
      expect(real, key(r)).toContain(key(r));
      expect(r.limits?.length ? r.name : r.note, key(r)).toBeTruthy();
    }
  });
});

describe('origin check', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    '%s: only from the site’s own page',
    async (method) => {
      const { app, seen } = guarded();
      const send = async (headers: Record<string, string>) =>
        (await app.request(`${SITE}/api/x`, { method, headers })).status;
      for (const origin of OTHERS) {
        expect(await send({ origin, cookie: 's=1' }), origin).toBe(403);
        expect(await send({ origin }), origin).toBe(403);
      }
      // Signed in, and the browser didn't say where the call comes from.
      expect(await send({ cookie: 's=1' })).toBe(403);
      expect(seen).toEqual([]);
      expect(await send({ origin: SITE, cookie: 's=1' })).toBe(200);
      expect(await send({})).toBe(200);
    },
  );

  it.each(['app', 'admin', 'www'])('holds on the %s site in the real API', async (name) => {
    const own = `https://${name}.soma.test`;
    const send = (origin: string) =>
      api.request(`${own}/api/workspaces/select`, {
        method: 'POST',
        headers: { origin, cookie: 's=1', 'content-type': 'application/json' },
        body: '{}',
      });
    const refused = await send('https://other.soma.test');
    expect([refused.status, await refused.json()]).toMatchObject([403, { code: 'WRONG_ORIGIN' }]);
    expect((await send(own)).status).toBe(401);
  });

  it('lets reading through, and the callbacks of other companies', async () => {
    const { app } = guarded();
    const headers = { origin: 'https://pay.test', cookie: 's=1' };
    expect((await app.request(`${SITE}/api/x`, { headers })).status).toBe(200);
    for (const p of ['whatsapp/webhook', 'autopay/webhook', 'autopay/return']) {
      const res = await app.request(`${SITE}/api/public/${p}`, { method: 'POST', headers });
      expect(res.status, p).toBe(200);
    }
  });

  it('accepts this computer’s addresses only in development and tests', async () => {
    const init = { method: 'POST', headers: { origin: 'http://localhost:5173', cookie: 's=1' } };
    for (const [env, status] of [
      ['development', 200],
      ['test', 200],
      ['preview', 403],
      ['production', 403],
      ['', 403],
    ] as const) {
      expect((await guarded(env).app.request(`${SITE}/api/x`, init)).status, env).toBe(status);
    }
  });
});

describe('the visitor’s address', () => {
  const of = (address?: string) => {
    let got = '';
    const app = new Hono().get('/', (c) => c.text((got = visitorAddress(c))));
    const headers = address === undefined ? {} : { 'cf-connecting-ip': address };
    return Promise.resolve(app.request('/', { headers })).then(() => got);
  };
  it('counts IPv4 as it is and IPv6 per home network', async () => {
    expect(await of('192.0.2.7')).toBe('192.0.2.7');
    expect(await of('::ffff:192.0.2.7')).toBe('192.0.2.7');
    expect(await of('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(await of('2001:0DB8:0001:0002:bbbb:0:0:9')).toBe('2001:db8:1:2::/64');
    expect(await of('2001:db8::1')).toBe('2001:db8:0:0::/64');
    for (const bad of [undefined, '', 'x', '1.2.3', "1'; --"])
      expect(await of(bad)).toBe('unknown');
  });

  it('a made-up header changes nothing, from the site’s proxy to the limit', async () => {
    const KEY = 'k'.repeat(64);
    const keys: string[] = [];
    const store = createMemoryRateLimitStorage();
    const route = OPEN_ROUTES.find((r) => r.path === '/api/public/rx/:token/meta');
    const app = new Hono();
    app.use('/api/*', dropForgedAddresses());
    app.get('/api/public/rx/:token/meta', async (c) => {
      const counting = {
        consume: (k: string, rule: { window: number; max: number }) => {
          keys.push(k);
          return store.consume(k, rule);
        },
      };
      if (!route) throw new Error('no such route');
      const refused = await overLimit(c, route, counting);
      return refused ?? c.json(Object.fromEntries(c.req.raw.headers));
    });
    const handler = createNodeHandler({
      fetch: (r) => app.fetch(r),
      health: () => Promise.resolve({ ok: true }),
      disk: () => Promise.resolve('ok'),
      proxyKey: KEY,
      waitUntil: () => undefined,
      closing: new AbortController().signal,
    });
    const server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { onRequest } = (await import(
      `data:text/javascript,${encodeURIComponent(SERVER_PROXY)}`
    )) as { onRequest(ctx: { request: Request; env: object }): Promise<Response> };
    const env = {
      API_ORIGIN: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
      API_PROXY_KEY: KEY,
    };
    try {
      // Cloudflare writes cf-connecting-ip itself, whatever the visitor sent.
      const call = (n: number) =>
        onRequest({
          env,
          request: new Request(`${SITE}/api/public/rx/token/meta`, {
            headers: {
              'cf-connecting-ip': '192.0.2.7',
              'x-forwarded-for': `10.0.0.${String(n)}`,
              'x-real-ip': `10.0.0.${String(n)}`,
              'true-client-ip': `10.0.0.${String(n)}`,
              forwarded: `for=10.0.0.${String(n)}`,
              'x-soma-visitor-ip': `10.0.0.${String(n)}`,
            },
          }),
        });
      const first = await call(1);
      expect(await first.text()).not.toContain('10.0.0.');
      for (let n = 2; n <= 40; n += 1) await (await call(n)).text();
      const last = await call(41);
      expect(last.status).toBe(429);
      expect(new Set(keys).size).toBe(2);
      expect(keys.join()).toContain('192.0.2.7');
      expect(keys.join()).not.toContain('10.0.0.');
    } finally {
      server.close();
    }
  });
});

describe('body sizes', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
  });

  it('every route that takes a body has a limit', () => {
    const max = (path: string) =>
      BODY_LIMITS.find((l) => l.path.test(path))?.max ?? DEFAULT_BODY_LIMIT;
    expect(max('/api/public/rx/t/verify')).toBe(16 * 1024);
    expect(max('/api/auth/sign-in/email-otp')).toBe(16 * 1024);
    expect(max('/api/consult/x/approve')).toBe(256 * 1024);
    // Above what the routes accept themselves: a 2 MB PDF in base64 and a 5 MB scan.
    expect(max('/api/rx/x/share')).toBeGreaterThan((2 * 1024 * 1024 * 4) / 3 + 1024);
    expect(max('/api/d/lab-lite/orders/x/results')).toBeGreaterThan(5 * 1024 * 1024);
    expect(max('/api/d/templates-formulary/formulary/upload/preview')).toBeGreaterThan(
      1024 * 1024 + 64 * 1024,
    );
    expect(max('/api/d/templates-formulary/formulary/upload/confirm')).toBeGreaterThan(1024 * 1024);
    expect(max('/api/d/ambient-scribe/x/chunks')).toBeGreaterThan(256 * 1024);
    // node-http.ts stops anything larger than this first.
    for (const l of BODY_LIMITS) expect(l.max).toBeLessThanOrEqual(10 * 1024 * 1024);
  });

  it('refuses by the declared size without reading, and accepts the largest', async () => {
    const { app, seen } = guarded();
    const send = (size: number, declared = size) =>
      app.request(`${SITE}/api/auth/x`, {
        method: 'POST',
        headers: { origin: SITE, 'content-length': String(declared) },
        body: 'x'.repeat(size),
      });
    const refused = await send(1, 16 * 1024 + 1);
    expect([refused.status, await refused.json()]).toMatchObject([413, { code: 'TOO_LARGE' }]);
    expect(seen).toEqual([]);
    expect((await send(16 * 1024)).status).toBe(200);
  });

  it('stops reading at the limit when no size was declared, over a real connection', async () => {
    const { app, seen } = guarded();
    const KEY = 'k'.repeat(64);
    const handler = createNodeHandler({
      fetch: (r) => app.fetch(r),
      health: () => Promise.resolve({ ok: true }),
      disk: () => Promise.resolve('ok'),
      proxyKey: KEY,
      waitUntil: () => undefined,
      closing: new AbortController().signal,
    });
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    const post = (chunks: string[]) =>
      new Promise<number | undefined>((done, fail) => {
        const headers = { 'x-soma-proxy-key': KEY, 'x-soma-site': SITE, origin: SITE };
        const req = request({ port, path: '/api/auth/x', method: 'POST', headers }, (res) => {
          res.resume();
          done(res.statusCode);
        });
        req.on('error', fail);
        for (const chunk of chunks) req.write(chunk);
        req.end();
      });
    expect(await post(['hello ', 'there'])).toBe(200);
    expect(seen).toEqual(['hello there']);
    expect(await post(Array<string>(5).fill('x'.repeat(4096)))).toBe(413);
    expect(seen).toHaveLength(1);
  });

  it('an unproven callback that is too large learns nothing', async () => {
    const res = await guarded().app.request(`${SITE}/api/public/autopay/webhook`, {
      method: 'POST',
      headers: { 'content-length': '99999999' },
      body: 'x',
    });
    expect([res.status, await res.text()]).toEqual([403, '']);
  });
});

describe('headers of every answer', () => {
  it('nothing about a clinic or patient is kept, and no software is named', async () => {
    const res = await guarded().app.request(`${SITE}/api/x`);
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    });
    expect(res.headers.get('strict-transport-security')).toContain('max-age=31536000');
    expect(res.headers.has('server') || res.headers.has('x-powered-by')).toBe(false);
  });

  it('replaces a weaker rule, keeps every cookie and a page’s own policy', async () => {
    const app = new Hono();
    app.use('*', answerHeaders());
    app.get('/api/logo', (c) => c.body('x', 200, { 'cache-control': 'private, max-age=300' }));
    app.get('/api/live', (c) => c.body(': x', 200, { 'content-type': 'text/event-stream' }));
    app.get('/api/page', (c) => {
      c.header('set-cookie', 'a=1', { append: true });
      c.header('set-cookie', 'b=2', { append: true });
      return c.html('<p>', 200, { 'content-security-policy': 'sandbox' });
    });
    app.get('/api/slow', (c) => c.json({}, 429, { 'x-retry-after': '42' }));
    const get = async (path: string) => (await app.request(path)).headers;
    expect((await get('/api/logo')).get('cache-control')).toBe('no-store');
    expect((await get('/api/live')).get('cache-control')).toBe('no-store, no-transform');
    const page = await get('/api/page');
    expect(page.getSetCookie()).toHaveLength(2);
    expect(page.get('content-security-policy')).toBe('sandbox');
    expect((await get('/api/slow')).get('retry-after')).toBe('42');
  });

  it('are on the API’s refusals and errors too', async () => {
    for (const path of ['/health', '/api/me', '/api/d/billing/none', '/nowhere']) {
      const res = await api.request(path);
      expect(res.headers.get('cache-control'), path).toBe('no-store');
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff');
    }
    const texts = await api.request('/api/public/content');
    expect(texts.headers.get('cache-control')).toMatch(/^public, max-age=/);
  });
});

describe('sign-in limits per address', () => {
  const RULE = { window: 60, max: 3 };
  it('let a whole clinic sign in behind one address, and end one address’s flood', async () => {
    let now = Date.UTC(2026, 11, 25);
    const store = signInLimits(createMemoryRateLimitStorage(() => now));
    const tries = async (path: string, n: number) => {
      let allowed = 0;
      for (let i = 0; i < n; i += 1) {
        if ((await store.consume(`192.0.2.7|${path}`, RULE)).allowed) allowed += 1;
      }
      return allowed;
    };
    expect(await tries('/email-otp/send-verification-otp', 40)).toBe(30);
    expect(await tries('/sign-in/email-otp', 70)).toBe(60);
    // Everything else keeps Better Auth's own rule.
    expect(await tries('/two-factor/verify-totp', 5)).toBe(3);
    let day = 30;
    for (let i = 0; i < 10; i += 1) {
      now += 11 * 60_000;
      day += await tries('/email-otp/send-verification-otp', 40);
    }
    expect(day).toBe(100);
  });
});
