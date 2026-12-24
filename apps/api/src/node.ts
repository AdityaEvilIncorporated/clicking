import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { createDb, sql } from '@clinic-os/db/client';
import { safeLog } from '@clinic-os/station/observability';
import {
  createLocalHubNamespace,
  type SqlStorageLike,
  type SqlValue,
} from '@clinic-os/station/realtime';
import { createApp, runScheduled, type Env } from './index';
import { createSharedObjects } from './node-dbs';
import { createNodeHandler } from './node-http';

/*
 * The API on our own server, next to Postgres (T-118). The same `app` as the Worker's (worker.ts).
 * What Cloudflare did for the Worker happens here:
 *   - database connections: PgBouncer on this machine, in transaction mode (infra/server/api.sh).
 *     It signs in for us over a Unix socket, so this process holds no database password;
 *   - live updates: the Durable Object's hub, in memory (local-hub.ts);
 *   - the every-minute jobs: a loop, which also runs at once after a start.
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

const openStore = (): SqlStorageLike => {
  const db = new DatabaseSync(':memory:');
  return {
    exec: <T extends Record<string, SqlValue>>(query: string, ...values: SqlValue[]) =>
      db.prepare(query).all(...(values as SQLInputValue[])) as T[],
  };
};

const env: Env = {
  ...settings,
  // An address without a host name: postgres.js then takes PGHOST, PgBouncer's socket folder.
  CONTROL_DATABASE_URL: 'postgres:///control',
  DEFAULT_PATIENT_DATABASE_URL: 'postgres:///patient',
  AUTH_DATABASE_URL: 'postgres:///auth',
  STORAGE_SWEEPER_DATABASE_URL: 'postgres:///sweeper',
  REALTIME_HUB: createLocalHubNamespace({ openStore }),
};
if (!process.env.PGHOST?.startsWith('/')) throw new Error('PGHOST must be a socket folder');

const shared = createSharedObjects();
const app = createApp({ shared });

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
  if ((await runScheduled(env, { waitUntil })) !== null) lastRun = Date.now();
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
async function health(): Promise<{ ok: boolean; problem?: string }> {
  if (!(await databasesAnswer())) return { ok: false, problem: 'database' };
  if (scheduler && Date.now() - lastRun > RUN_LATE_MS) return { ok: false, problem: 'jobs' };
  return { ok: true };
}

// ── Server ──────────────────────────────────────────────────────────────────────────────────
const handler = createNodeHandler({
  fetch: (request, ctx) => app.fetch(request, env, ctx as ExecutionContextLike),
  health,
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
