import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { WaitUntil } from './db';

/*
 * Between Node's HTTP server and the API's fetch handler (T-118).
 *
 * Requests come from the sites' /api proxy (infra/deploy/pages-site.mjs) through the Cloudflare
 * tunnel. The proxy proves itself with a shared key and says which site and which visitor it
 * speaks for. Without the key nothing but /health answers: otherwise anyone who found the API's
 * own address could claim any visitor address and get around the sign-in limits.
 */

/** Larger than any upload the API accepts (a prescription PDF of 5 MB in base64). */
export const MAX_BODY_BYTES = 10 * 1024 * 1024;

export const PROXY_KEY_HEADER = 'x-soma-proxy-key';
export const SITE_HEADER = 'x-soma-site';
export const VISITOR_HEADER = 'x-soma-visitor-ip';

type Fetch = (request: Request, ctx: WaitUntil) => Response | Promise<Response>;

function sameKey(given: string | undefined, expected: string): boolean {
  const a = Buffer.from(given ?? '');
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const single = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

class TooLargeError extends Error {}

async function* limited(req: IncomingMessage): AsyncGenerator<Buffer> {
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) throw new TooLargeError('body too large');
    yield chunk;
  }
}

function toRequest(req: IncomingMessage, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headersDistinct)) {
    for (const v of value ?? []) headers.append(name, v);
  }
  // Only the proxy's word counts for these. Cloudflare's own values name the proxy, not the visitor.
  const visitor = headers.get(VISITOR_HEADER);
  for (const h of ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip']) headers.delete(h);
  if (visitor) headers.set('cf-connecting-ip', visitor);
  const site = headers.get(SITE_HEADER) ?? 'http://127.0.0.1';
  for (const h of [PROXY_KEY_HEADER, SITE_HEADER, VISITOR_HEADER]) headers.delete(h);

  const url = new URL(site);
  // Set apart, so that a path like //other.example can't change the site.
  const [path = '/', query] = (req.url ?? '/').split(/\?(.*)/s);
  url.pathname = path;
  url.search = query ?? '';
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  return new Request(url, {
    method: req.method ?? 'GET',
    headers,
    signal,
    ...(hasBody ? { body: Readable.toWeb(Readable.from(limited(req))), duplex: 'half' } : {}),
  } as RequestInit);
}

/** The same number as soma-check's (infra/server/check.sh). */
export const DISK_FULL_PERCENT = 80;
export type DiskState = 'ok' | 'filling';

/** From statfs, counted as `df` does: the part kept for the system is not free space. */
export function diskState(fs: { blocks: number; bfree: number; bavail: number }): DiskState {
  const used = fs.blocks - fs.bfree;
  return Math.ceil((used * 100) / (used + fs.bavail)) < DISK_FULL_PERCENT ? 'ok' : 'filling';
}

export interface NodeHandlerOptions {
  fetch: Fetch;
  /** Answers /health: 200 when the API can work, 503 with a reason when it can't. */
  health: () => Promise<{ ok: boolean; problem?: string }>;
  /**
   * /health?disk also says whether the disk fills up, for the daily check (T-141). Kept apart from
   * /health: a full disk must not make the watcher restart an API that works.
   */
  disk: () => Promise<DiskState>;
  proxyKey: string;
  waitUntil: (promise: Promise<unknown>) => void;
  /** Aborted at shutdown: ends the live-update connections, which would otherwise never end. */
  closing: AbortSignal;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function createNodeHandler(options: NodeHandlerOptions) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method === 'GET' && (req.url === '/health' || req.url === '/health?disk')) {
      const health = await options.health();
      const disk = req.url === '/health' ? {} : { disk: await options.disk().catch(() => null) };
      return json(res, health.ok ? 200 : 503, { ...health, ...disk });
    }
    if (!sameKey(single(req.headers[PROXY_KEY_HEADER]), options.proxyKey)) {
      return json(res, 403, { ok: false, code: 'PROXY_ONLY' });
    }
    if (Number(req.headers['content-length'] ?? 0) > MAX_BODY_BYTES) {
      res.setHeader('connection', 'close');
      return json(res, 413, { ok: false, code: 'TOO_LARGE' });
    }
    const gone = new AbortController();
    res.once('close', () => {
      gone.abort();
    });
    try {
      const request = toRequest(req, gone.signal);
      const response = await options.fetch(request, { waitUntil: options.waitUntil });
      for (const [name, value] of response.headers) {
        if (name !== 'set-cookie') res.setHeader(name, value);
      }
      const cookies = response.headers.getSetCookie();
      if (cookies.length > 0) res.setHeader('set-cookie', cookies);
      res.writeHead(response.status);
      if (!response.body || req.method === 'HEAD') {
        await response.body?.cancel();
        res.end();
        return;
      }
      res.flushHeaders();
      const body = Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>);
      // Only a live connection is cut at shutdown. Every other reply may finish.
      const live = response.headers.get('content-type')?.startsWith('text/event-stream');
      await (live ? pipeline(body, res, { signal: options.closing }) : pipeline(body, res));
    } catch {
      // The visitor left, the server is closing, or the body was too large. Nothing to log: the
      // API reports its own errors, without request contents.
      if (!res.headersSent && !res.destroyed) json(res, 500, { ok: false, code: 'INTERNAL' });
      else res.destroy();
    }
  };
}
