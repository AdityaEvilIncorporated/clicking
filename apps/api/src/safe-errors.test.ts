import { readdirSync, readFileSync } from 'node:fs';
import { createDb } from '@clinic-os/db/client';
import {
  createStaticEntitlements,
  defineDockApi,
  defineManifest,
  defineSettings,
} from '@clinic-os/dock-sdk/server';
import { ErrorReplySchema } from '@clinic-os/schemas';
import { DrizzleQueryError, sql } from 'drizzle-orm';
import type { MiddlewareHandler } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from './index';

/*
 * T-080: a database failure must not put patient details in a log or a reply. Everything here is
 * made up. The failures are real Drizzle errors, whose text holds the SQL and its values.
 */
const NAME = 'Zztest Madeupname';
const PHONE = '9000012345';
const TOKEN = 'mAdEuPrXtOkEn-Zq81_000111222333444555666777';
const SECRETS = [NAME, 'zztest', 'Madeupname', PHONE, TOKEN, 'mAdEuP', 'insert into', 'select '];

const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const USER = '00000000-0000-4000-8000-0000000001a1';

const queryError = () =>
  new DrizzleQueryError(
    'insert into "patients" ("full_name", "phone", "token") values ($1, $2, $3)',
    [NAME, PHONE, TOKEN],
    Object.assign(new Error(`duplicate key: (phone)=(${PHONE}) already exists`), { code: '23505' }),
  );

const failing = () => Promise.reject(queryError());

/** Signs a made-up doctor in, on databases where every query fails. */
const failingClinic: MiddlewareHandler = async (c, next) => {
  c.set('session', {
    user: {
      id: USER,
      email: 'synthetic.user@example.test',
      full_name: 'Test Member',
      is_super_admin: false,
      two_factor_enabled: false,
    },
    memberships: [
      {
        clinic_id: CLINIC,
        clinic_name: 'Test Clinic',
        clinic_slug: 'test-clinic',
        city: null,
        role: 'receptionist',
      },
    ],
    activeClinicId: CLINIC,
    activeRole: 'receptionist',
  });
  c.set('clinic', { userId: USER, clinicId: CLINIC });
  c.set('role', 'receptionist');
  const db = new Proxy({}, { get: () => failing });
  c.set('dbs', {
    control: { db },
    clinicDb: { withClinic: failing, ensureFresh: failing },
    getDefaultPatientDb: () => db,
  });
  await next();
};

const manifest = defineManifest({
  id: 'error-probe',
  name: 'Error Probe',
  version: '0.1.0',
  tier: 'shell',
  description: 'Test dock whose database fails (T-080).',
  routes: [],
  sidebar: [],
  slots: [],
  capabilities: { provides: [], requires: [] },
  events: { emits: [], consumes: [] },
  tables: [],
  meters: [],
});

const probeDock = {
  manifest,
  settings: defineSettings(z.object({})),
  api: defineDockApi(manifest, (r) => {
    // A real query to a port where no database listens.
    r.get('/unreachable/:token', async (c) => {
      const handle = createDb('postgres://made_up:made_up@127.0.0.1:1/none', { max: 1 });
      try {
        await handle.db.execute(sql`select ${NAME}, ${PHONE}, ${c.req.param('token')}`);
      } finally {
        await handle.sql.end({ timeout: 1 });
      }
      return c.json({ ok: true });
    });
    r.post('/broken', () => {
      throw queryError();
    });
  }),
};

const app = createApp({
  docks: [probeDock],
  entitlements: createStaticEntitlements({ enabled: ['error-probe'] }),
  auth: failingClinic,
});

const printed: string[] = [];
const show = (value: unknown): string =>
  value instanceof Error
    ? `${value.stack ?? ''} ${value.message} ${JSON.stringify(value)} ${show(value.cause)}`
    : typeof value === 'string'
      ? value
      : String(JSON.stringify(value));

beforeEach(() => {
  printed.length = 0;
  for (const m of ['log', 'info', 'debug', 'warn', 'error'] as const) {
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      printed.push(args.map(show).join(' '));
    });
  }
});
afterEach(() => vi.restoreAllMocks());

function expectNoSecrets(text: string) {
  for (const s of SECRETS) expect(text.toLowerCase()).not.toContain(s.toLowerCase());
}

const post = (body: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

describe('database failures stay private (T-080)', () => {
  it.each([
    ['new patient', '/api/patients', post({ full_name: NAME, phone: PHONE }), '/api/patients'],
    ['patient search', '/api/patients/search', post({ q: NAME }), '/api/patients/search'],
    ['search by phone', '/api/patients/search', post({ q: PHONE }), '/api/patients/search'],
    ['prescription link', `/api/public/rx/${TOKEN}/meta`, {}, '/api/public/rx/:token/meta'],
    ['unhandled, in a dock', '/api/d/error-probe/broken', post({}), '/api/d/error-probe/broken'],
    [
      'unhandled, database down',
      `/api/d/error-probe/unreachable/${TOKEN}`,
      {},
      '/api/d/error-probe/unreachable/:token',
    ],
  ])('%s', async (_name, path, init, route) => {
    const res = await app.request(path, init);
    expect(res.status).toBe(500);
    const text = await res.text();
    expectNoSecrets(text);
    const reply = ErrorReplySchema.parse(JSON.parse(text));
    expect(reply.error).toBe('Unexpected server error');

    // Exactly one line, with the reference from the reply, and nothing else in it.
    expect(printed).toHaveLength(1);
    expectNoSecrets(printed[0] ?? '');
    expect(JSON.parse(printed[0] ?? '')).toEqual({
      level: 'error',
      code: reply.code,
      support_ref: reply.support_ref,
      route,
      clinic_id: CLINIC,
      status: 500,
      duration_ms: expect.any(Number) as number,
    });
  });

  it('covers errors thrown before any route runs', async () => {
    const broken = createApp({
      entitlements: createStaticEntitlements({ enabled: [] }),
      auth: () => failing(),
    });
    const res = await broken.request(`/api/patients?q=${encodeURIComponent(NAME)}`);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(ErrorReplySchema.parse(JSON.parse(text)).code).toBe('DATABASE_ERROR');
    expectNoSecrets(text);
    expect(printed).toHaveLength(1);
    expectNoSecrets(printed.join('\n'));
  });
});

describe('logging rules (T-080)', () => {
  it('no code in apps/api/src calls console directly: use safeLog', () => {
    const dir = new URL('.', import.meta.url);
    const offenders = readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) =>
        /\bconsole\b\s*(?:\??\.|\[)|[=(,]\s*console\b/.test(
          readFileSync(new URL(f, dir), 'utf8').replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, ''),
        ),
      );
    expect(offenders).toEqual([]);
  });

  it('Cloudflare never logs request addresses, in production or preview', () => {
    const config = JSON.parse(
      readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/,(\s*[}\]])/g, '$1'),
    ) as { observability: unknown; env: { preview: { observability: unknown } } };
    const expected = {
      enabled: true,
      redact_query_string: true,
      logs: { enabled: true, invocation_logs: false },
      traces: { enabled: false },
    };
    expect(config.observability).toEqual(expected);
    expect(config.env.preview.observability).toEqual(expected);
  });
});
