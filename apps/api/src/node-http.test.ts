import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createNodeHandler, diskState, MAX_BODY_BYTES } from './node-http';

const KEY = 'k'.repeat(64);
let server: Server | undefined;
const closing = new AbortController();
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

async function serve(fetch: (r: Request) => Response | Promise<Response>, ok = true) {
  const handler = createNodeHandler({
    fetch,
    health: () => Promise.resolve(ok ? { ok } : { ok, problem: 'database' }),
    disk: () => Promise.resolve('filling'),
    proxyKey: KEY,
    waitUntil: () => undefined,
    closing: closing.signal,
  });
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
}

/** node:http, because fetch hides or refuses some headers and paths. */
const ask = (
  port: number,
  path: string,
  headers: Record<string, string> = {},
  method = 'GET',
  body?: string,
) =>
  new Promise<{ status: number; headers: IncomingHttpHeaders; text: string }>((done, fail) => {
    const req = request({ port, path, method, headers, host: '127.0.0.1' }, (res) => {
      let text = '';
      res.on('data', (d: Buffer) => (text += d.toString()));
      res.on('end', () => {
        done({ status: res.statusCode ?? 0, headers: res.headers, text });
      });
    });
    req.on('error', fail);
    req.end(body);
  });
const proxied = { 'x-soma-proxy-key': KEY, 'x-soma-site': 'https://site.test' };

describe('API on our own server: HTTP side (T-118)', () => {
  it('answers only /health without the sites’ key', async () => {
    let calls = 0;
    const port = await serve(() => new Response(String((calls += 1))));
    expect((await ask(port, '/health')).text).toBe('{"ok":true}');
    for (const key of ['', 'wrong', `${KEY}x`]) {
      expect((await ask(port, '/api/docks', { 'x-soma-proxy-key': key })).status).toBe(403);
    }
    expect((await ask(port, '/health?x')).status).toBe(403);
    expect(calls).toBe(0);
    expect((await ask(port, '/api/docks', proxied)).status).toBe(200);
  });

  it('reports a problem on /health with 503', async () => {
    const res = await ask(await serve(() => new Response(), false), '/health');
    expect([res.status, res.text]).toEqual([503, '{"ok":false,"problem":"database"}']);
  });

  it('says on /health?disk that the disk fills up, and is still well (T-141)', async () => {
    const res = await ask(await serve(() => new Response()), '/health?disk');
    expect([res.status, res.text]).toEqual([200, '{"ok":true,"disk":"filling"}']);
    // 1000 blocks, 50 of them kept for the system: `df` says 80% from 760 used blocks (of 950).
    const used = (n: number) => diskState({ blocks: 1000, bfree: 1000 - n, bavail: 950 - n });
    expect([used(0), used(750), used(760), used(950)]).toEqual(['ok', 'ok', 'filling', 'filling']);
  });

  it('passes site, path, visitor, body and cookies on, and never the key', async () => {
    let seen: Request | undefined;
    let body = '';
    const port = await serve(async (r) => {
      seen = r;
      body = await r.text();
      const headers = new Headers({ 'content-type': 'text/plain' });
      headers.append('set-cookie', 'a=1; HttpOnly');
      headers.append('set-cookie', 'b=2; Expires=Wed, 01 Jan 2031 00:00:00 GMT');
      return new Response('done', { status: 201, headers });
    });
    const res = await ask(
      port,
      '//evil.test/api/x?q=a%20b',
      {
        ...proxied,
        'x-soma-visitor-ip': '192.0.2.7',
        'cf-connecting-ip': '198.51.100.9',
        'x-forwarded-for': '198.51.100.9',
        cookie: 's=1',
      },
      'POST',
      'hello',
    );
    expect([res.status, res.text, body]).toEqual([201, 'done', 'hello']);
    expect(res.headers['set-cookie']).toHaveLength(2);
    expect(new URL(seen?.url ?? '').origin).toBe('https://site.test');
    expect(new URL(seen?.url ?? '').search).toBe('?q=a%20b');
    const h = seen?.headers;
    expect(h?.get('cf-connecting-ip')).toBe('192.0.2.7');
    expect(h?.get('x-forwarded-for')).toBeNull();
    expect(h?.get('x-soma-proxy-key')).toBeNull();
    expect(h?.get('cookie')).toBe('s=1');
  });

  it('refuses a body over the limit before the API reads it', async () => {
    let calls = 0;
    const port = await serve(() => new Response(String((calls += 1))));
    const headers = { ...proxied, 'content-length': String(MAX_BODY_BYTES + 1) };
    const status = await new Promise((done) => {
      const req = request({ port, path: '/api/x', method: 'POST', headers }, (res) => {
        done(res.statusCode);
        req.destroy();
      });
      req.on('error', () => undefined);
      req.write('x');
    });
    expect([status, calls]).toEqual([413, 0]);
  });

  it('tells the API when the visitor leaves a live connection', async () => {
    let left: () => void = () => undefined;
    const gone = new Promise<void>((done) => (left = done));
    const port = await serve((r) => {
      r.signal.addEventListener('abort', () => {
        left();
      });
      return new Response(
        new ReadableStream({
          start: (c) => {
            c.enqueue(new TextEncoder().encode(': connected\n\n'));
          },
        }),
      );
    });
    const req = request({ port, path: '/api/realtime/stream', headers: proxied }, (res) => {
      res.once('data', () => req.destroy());
      res.on('error', () => undefined);
    });
    req.on('error', () => undefined);
    req.end();
    await gone;
  });
});
