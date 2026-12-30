import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { createDb, sql } from '@clinic-os/db/client';
import { safeLog } from '@clinic-os/station/observability';
import {
  createLocalHubNamespace,
  createServerRateLimitStorage,
  type SqlStorageLike,
  type SqlValue,
} from '@clinic-os/station/realtime';
import { siteOrigins, startProblem } from './env';
import { createApp, runScheduled, type Env } from './index';
import { createSharedObjects } from './node-dbs';
import { createNodeHandler, diskState } from './node-http';

/*
 * The API on our own server, next to Postgres (T-118). The same `app` as the Worker's (worker.ts).
 * What Cloudflare did for the Worker happens here:
 *   - database connections: PgBouncer on this machine, in transaction mode (infra/server/api.sh).
 *     It signs in for us over a Unix socket, so this process holds no database password;
 *   - live updates: the Durable Object's hub, in memory (local-hub.ts);
 *   - the every-minute jobs: a loop, which also runs at once after a start;
 *   - sign-in limits: counted in memory, because this is the only process (T-139).
 *
 * systemd starts it, restarts it and holds its port open meanwhile, so that requests wait instead
 * of failing. Settings come from one protected JSON file that systemd hands over.
 */

const RUN_EVERY_MS = 60_000;
/** Two missed runs. Recordings must be gone within 5 minutes, and a restart takes one. */
const RUN_LATE_MS = 150_000;

const credentials = process.env.CREDENTIALS_DIRECTORY;
if (!credentials) throw new Error('CREDENTIALS_DIRECTORY is not set: start this with systemd');
const settings = JSON.parse(readFileSync(join(credentials, 'settings'), 'utf8')) as Env & {
  API_PROXY_KEY?: string;
};
const proxyKey = settings.API_PROXY_KEY ?? '';
if (proxyKey.length < 32) throw new Error('API_PROXY_KEY is missing or shorter than 32');
/** Ends the program with one line that names a setting, never its value. systemd tries again. */
function refuse(problem: string): never {
  process.stderr.write(`refused to start: ${problem}\n`);
  process.exit(1);
}
const problem = startProblem(settings);
if (problem) refuse(problem);

const openStore = (): SqlStorageLike => {
  const db = new DatabaseSync(':memory:');
  return {
    exec: <T extends Record<string, SqlValue>>(query: string, ...values: SqlValue[]) =>
      db.prepare(query).all(...(values as SQLInputValue[])) as T[],
  };
};

const signInLimits = createServerRateLimitStorage();
const [clinicSite] = siteOrigins(settings);
const env: Env = {
  ...settings,
  SIGN_IN_LIMITS: signInLimits,
  // An address without a host name: postgres.js then takes PGHOST, PgBouncer's socket folder.
  CONTROL_DATABASE_URL: 'postgres:///control',
  DEFAULT_PATIENT_DATABASE_URL: 'postgres:///patient',
  AUTH_DATABASE_URL: 'postgres:///auth',
  STORAGE_SWEEPER_DATABASE_URL: 'postgres:///sweeper',
  REALTIME_HUB: createLocalHubNamespace({ openStore }),
  // This server has IPv6 only and Razorpay IPv4 only: the clinic site passes the calls on (T-180).
  ...(clinicSite ? { RAZORPAY_RELAY: { origin: clinicSite, key: proxyKey } } : {}),
};
if (!process.env.PGHOST?.startsWith('/')) throw new Error('PGHOST must be a socket folder');

const shared = createSharedObjects();
const app = createApp({ shared, rateLimit: { storage: signInLimits } });

const pending = new Set<Promise<unknown>>();
const waitUntil = (promise: Promise<unknown>): void => {
  const settled = promise
    .catch(() => {
      safeLog('error', { code: 'INTERNAL_ERROR' });
    })
    .finally(() => pending.delete(settled));
  pending.add(settled);
};
const closing = new AbortController();

// ── Every minute ────────────────────────────────────────────────────────────────────────────
const scheduler = process.env.SOMA_SCHEDULER !== 'off';
let lastRun = Date.now();
let timer: NodeJS.Timeout | undefined;
async function everyMinute(): Promise<void> {
  const started = Date.now();
  // null: it could not run, and said why in the log. Then lastRun gets old and /health fails.
  if ((await dataFits()) && (await runScheduled(env, { waitUntil })) !== null) lastRun = Date.now();
  if (closing.signal.aborted) return;
  timer = setTimeout(
    () => void everyMinute(),
    Math.max(1_000, RUN_EVERY_MS - (Date.now() - started)),
  );
}

// ── Health ──────────────────────────────────────────────────────────────────────────────────
const probes = [env.CONTROL_DATABASE_URL, env.DEFAULT_PATIENT_DATABASE_URL].map((url) =>
  createDb(url as string, { max: 1 }),
);
let probing: Promise<boolean> | undefined;
let probedAt = 0;
/** At most one question to the databases every 5 seconds, however often /health is asked. */
function databasesAnswer(): Promise<boolean> {
  if (!probing || Date.now() - probedAt > 5_000) {
    probedAt = Date.now();
    probing = Promise.race([
      Promise.all(probes.map((p) => p.db.execute(sql`SELECT 1`))).then(() => true),
      new Promise<boolean>((done) => setTimeout(done, 10_000, false).unref()),
    ]).catch(() => false);
  }
  return probing;
}

// ── Real or made-up data ────────────────────────────────────────────────────────────────────
const readDataMode = async (): Promise<string | undefined> => {
  const [row] = await (probes[0] as (typeof probes)[number]).db.execute<{ mode: string }>(
    sql`SELECT app.runtime_integrations_snapshot() ->> 'data_mode' AS mode`,
  );
  return row?.mode;
};
let fits: Promise<boolean> | undefined;
/**
 * A test server's settings never work on real data: it could show sign-in codes or use a free AI.
 * Asked until the database has answered once. False: it has not answered yet.
 */
function dataFits(): Promise<boolean> {
  fits ??= readDataMode().then(
    (mode) => {
      if (mode === 'real' && settings.APP_ENV !== 'production') {
        refuse('the database holds real data and APP_ENV is not production');
      }
      return mode !== undefined;
    },
    () => {
      fits = undefined;
      return false;
    },
  );
  return fits;
}

// ── Version ─────────────────────────────────────────────────────────────────────────────────
/** Written by infra/server/build-api.mjs, next to this file. */
const release = (() => {
  try {
    return JSON.parse(readFileSync(new URL('release.json', import.meta.url), 'utf8')) as {
      commit?: string;
      tag?: string;
    };
  } catch {
    return {};
  }
})();
const digest = (text: string) => createHash('sha256').update(text).digest();
/**
 * For the release (infra/deploy/production.mjs), which asks through each site's own address. The
 * site adds its key to every visitor's call, so the caller must show the key itself, too. Anyone
 * else gets the API's usual 404.
 */
async function versionReply(request: Request): Promise<Response | null> {
  if (request.method !== 'GET' || new URL(request.url).pathname !== '/api/version') return null;
  const shown = request.headers.get('x-soma-release-key');
  if (!shown || !timingSafeEqual(digest(shown), digest(proxyKey))) return null;
  const { commit = null, tag = null } = release;
  return Response.json(
    { ok: true, commit, tag, data: await readDataMode(), sites: siteOrigins(settings) },
    { headers: { 'cache-control': 'no-store' } },
  );
}

async function health(): Promise<{ ok: boolean; problem?: string }> {
  if (!(await databasesAnswer()) || !(await dataFits())) return { ok: false, problem: 'database' };
  if (scheduler && Date.now() - lastRun > RUN_LATE_MS) return { ok: false, problem: 'jobs' };
  return { ok: true };
}

// ── Server ──────────────────────────────────────────────────────────────────────────────────
const handler = createNodeHandler({
  async fetch(request, ctx) {
    if (!(await dataFits())) {
      return Response.json({ ok: false, code: 'DATABASE_UNAVAILABLE' }, { status: 503 });
    }
    return (await versionReply(request)) ?? app.fetch(request, env, ctx as ExecutionContextLike);
  },
  health,
  // The databases, their backups and this program share the server's one disk.
  disk: async () => diskState(await statfs('/')),
  proxyKey,
  waitUntil,
  closing: closing.signal,
});
type ExecutionContextLike = Parameters<typeof app.fetch>[2];
const server = createServer((req, res) => void handler(req, res));
server.keepAliveTimeout = 95_000; // longer than cloudflared's 90 s, so that it never reuses a closed one
server.headersTimeout = 20_000;
server.requestTimeout = 120_000;

async function stop(): Promise<void> {
  if (closing.signal.aborted) return;
  clearTimeout(timer);
  // systemd keeps the port: from here on new requests wait for the next start.
  const closed = new Promise((done) => server.close(done));
  // Requests that are being answered finish. Live updates end, and the browsers come back.
  setTimeout(() => closing.abort(), 100);
  setTimeout(() => server.closeAllConnections(), 15_000).unref();
  await closed;
  await Promise.all(pending);
  await shared.close();
  await Promise.all(probes.map((p) => p.sql.end({ timeout: 2 })));
  process.exit(0);
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());

const port = process.env.SOMA_PORT;
if (process.env.LISTEN_FDS === '1') server.listen({ fd: 3 });
else if (port) server.listen(Number(port), '127.0.0.1');
else throw new Error('no socket from systemd and no SOMA_PORT');
if (scheduler) void everyMinute();
process.stdout.write('ready\n');
