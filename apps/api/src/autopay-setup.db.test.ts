import { randomUUID } from 'node:crypto';
import { deriveIntegrationsKey, encryptIntegrationSecrets } from '@clinic-os/db/crypto';
import { istToday } from '@clinic-os/db/deals';
import {
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  makeClinic,
  openStack,
  type ClinicWorld,
  type World,
} from '@clinic-os/db/testing';
import {
  IntegrationRegistry,
  type FetchLike,
  type RuntimeIntegrationsSnapshot,
} from '@clinic-os/station/integrations';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { registerAutopayRoutes } from './admin/autopay';
import type { AdminRouter } from './admin/shared';
import type { AuthRouteVariables } from './auth-routes';
import { addDays, runAutopayJob } from './autopay-job';
import { registerAutopayPublicRoutes } from './autopay-webhook-routes';

/*
 * T-132: setting autopay up, terms that wait for real money, and keys that stop working. Real
 * control database and real rules; Razorpay is a stand-in that answers as its docs say. Made-up
 * keys, no network, no money.
 */

const s = openStack();
const controlDb = s.orm('controlApp');
const today = istToday();
let w: World;
let app: Hono<{ Variables: AuthRouteVariables }>;
let who: { id: string; clinic?: ClinicWorld };
/** How Razorpay answers a question about keys or an approval. */
let answers: number | 'down' = 200;
const asked: string[] = [];
/** The way to Razorpay from our own server: without it nothing there can be reached (T-180). */
const RELAY = { origin: 'https://web.example.test', key: 'made-up' };
const ways: unknown[] = [];
const PAGE = 'https://rzp.io/i/made-up';

const razorpay: FetchLike = async (input, init) => {
  asked.push(`${init?.method ?? 'GET'} ${String(input)}`);
  if (answers === 'down') throw new Error('no network');
  if (init?.method === 'POST') return Response.json({ id: 'inv_1', short_url: PAGE });
  return Response.json({ items: [] }, { status: answers });
};
class TestRegistry extends IntegrationRegistry {
  override resolveAutopayProvider(
    ...[env, snapshot, o]: Parameters<IntegrationRegistry['resolveAutopayProvider']>
  ) {
    ways.push(env.RAZORPAY_RELAY);
    return super.resolveAutopayProvider(env, snapshot, { ...o, fetch: razorpay });
  }
  override checkAutopayKeys(
    ...[env, snapshot]: Parameters<IntegrationRegistry['checkAutopayKeys']>
  ) {
    ways.push(env.RAZORPAY_RELAY);
    return super.checkAutopayKeys(env, snapshot, razorpay);
  }
}

beforeAll(async () => {
  w = await buildWorld(s);
  app = new Hono<{ Variables: AuthRouteVariables }>();
  app.use(async (c, next) => {
    const [row] = await s.controlApp<{ snapshot: RuntimeIntegrationsSnapshot }[]>`
      SELECT app.runtime_integrations_snapshot() AS snapshot`;
    c.set('session', {
      user: {
        id: who.id,
        email: 'person@example.test',
        full_name: 'Test Person',
        is_super_admin: !who.clinic,
        two_factor_enabled: true,
      },
      memberships: [],
      activeClinicId: who.clinic?.clinicId ?? null,
      activeRole: who.clinic ? 'owner' : null,
      totp_verified_at: new Date().toISOString(),
    } as never);
    c.set('dbs', { control: { db: controlDb } } as never);
    c.set('integrationRegistry' as never, new TestRegistry() as never);
    c.set('integrationsSnapshot' as never, row?.snapshot as never);
    await next();
  });
  registerAutopayRoutes(app as unknown as AdminRouter, {
    emit: async () => undefined,
    getEncryptionKey: () => DEV_CLINIC_DB_ENCRYPTION_KEY,
    getEnv: () => ({
      CLINIC_DB_ENCRYPTION_KEY: DEV_CLINIC_DB_ENCRYPTION_KEY,
      RAZORPAY_RELAY: RELAY,
    }),
  });
  registerAutopayPublicRoutes(app as never, {
    getEnv: () => ({
      WEB_ORIGIN: 'https://web.example.test',
      CLINIC_DB_ENCRYPTION_KEY: DEV_CLINIC_DB_ENCRYPTION_KEY,
    }),
  });
});
const reset = async () => {
  await s.control`DELETE FROM provider_configs WHERE kind = 'payments'`;
  await s.control`UPDATE system_settings SET data_mode = 'synthetic'`;
  await s.control`UPDATE autopay_live SET config_version = NULL, webhook_set_for = NULL,
    upi_on_for = NULL, upi_high_on_for = NULL, tried_at = NULL, keys_state = NULL, keys_version = NULL`;
};
beforeEach(async () => {
  await reset();
  answers = 200;
  asked.length = 0;
});
afterAll(async () => {
  await reset();
  await s.end();
});

/** Saves keys, as AI and connections does: every save is a new version. */
async function saveKeys(environment: 'test' | 'live') {
  const secret = await encryptIntegrationSecrets(
    await deriveIntegrationsKey(DEV_CLINIC_DB_ENCRYPTION_KEY),
    'payments',
    'razorpay',
    {
      keyId: `rzp_${environment}_MADEUP`,
      keySecret: 'made-up-secret',
      webhookSecret: 'made-up-secret-2',
    },
  );
  await s.control`INSERT INTO provider_configs (kind, provider_id, enabled, settings, secret_enc)
    VALUES ('payments', 'razorpay', true, ${s.control.json({ environment })}, ${secret})
    ON CONFLICT (kind) DO UPDATE SET settings = EXCLUDED.settings, secret_enc = EXCLUDED.secret_enc,
      version = provider_configs.version + 1`;
}
const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const admin = (method: string, path: string, body?: unknown) => {
  who = { id: w.superAdminId };
  return call(method, `/api/admin${path}`, body);
};
const owner = (c: ClinicWorld, method: string, path = '', body?: unknown) => {
  who = { id: c.ownerId, clinic: c };
  return call(method, `/api/owner/autopay${path}`, body);
};
const overview = async () => (await admin('GET', '/autopay')).body;
const viewOf = async (c: ClinicWorld) =>
  (await admin('GET', `/clinics/${c.clinicId}/autopay`)).body;
const setLive = (live: boolean) => admin('POST', '/autopay/live', { live, confirm: true });
const terms = {
  amount_paise: 500000,
  max_paise: 500000,
  billing_period: 'monthly',
  first_charge_on: addDays(today, 3),
  ends_on: null,
};
const sendFirst = (c: ClinicWorld, change: object = {}) =>
  admin('POST', `/clinics/${c.clinicId}/autopay`, { ...terms, first_only: true, ...change });
const rowsOf = (c: ClinicWorld) => s.control<{ id: string; status: string }[]>`
  SELECT id, status FROM clinic_autopays WHERE clinic_id = ${c.clinicId} AND first_charge_on > '2021-01-01'`;
const created = async (c: ClinicWorld) =>
  (
    await s.control`SELECT id FROM platform_audit_events
      WHERE target = ${`clinic:${c.clinicId}`} AND action = 'autopay.created'`
  ).length;
let n = 400;
const clinic = () => makeClinic(s, 'Setup', (n += 1));
/** The job's minute, on the same India day as `today`: the clock's own hour can be the day before. */
const JOB_TIME = Date.parse(`${today}T06:07:00Z`);
const run = () =>
  runAutopayJob(
    {
      CONTROL_DATABASE_URL: CONTROL_APP_URL,
      CLINIC_DB_ENCRYPTION_KEY: DEV_CLINIC_DB_ENCRYPTION_KEY,
    } as never,
    JOB_TIME,
    { fetch: razorpay },
  );

describe('one click', () => {
  it('makes one proposal of two clicks, and never replaces what is there', async () => {
    await saveKeys('test');
    const c = await clinic();
    const both = await Promise.all([sendFirst(c), sendFirst(c)]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(await rowsOf(c)).toHaveLength(1);
    expect(await created(c)).toBe(1);
    expect((await sendFirst(c, { amount_paise: 400000 })).body.code).toBe('NOT_POSSIBLE');
    expect((await viewOf(c)).waiting).toMatchObject({ amount_paise: 500000, offer: 'offered' });
  });
});

describe('terms that wait for real money', () => {
  it('are hidden from the clinic until a Super Admin says yes, then offered by themselves', async () => {
    await saveKeys('live');
    const c = await clinic();
    expect((await sendFirst(c)).status).toBe(201);
    expect(await viewOf(c)).toMatchObject({ connection: 'live_off', waiting: { offer: 'held' } });
    expect((await owner(c, 'GET')).body.waiting).toBeNull();
    const id = (await rowsOf(c))[0]?.id;
    const approve = () =>
      owner(c, 'POST', '/approve', { autopay_id: id, phone: '9000000000', method: 'card' });
    expect((await approve()).status).toBe(409);
    // Also past the API: the database itself says no.
    const [direct] = await s.controlApp.begin(async (q) => {
      await q`SELECT set_config('app.user_id', ${c.ownerId}, true), set_config('app.clinic_id', ${c.clinicId}, true)`;
      return q`SELECT app.autopay_start_approval(${id ?? ''}::uuid, ${`soma-${randomUUID()}`}) AS ref`;
    });
    expect(direct?.ref).toBeNull();

    await setLive(true);
    expect((await owner(c, 'GET')).body.waiting).toMatchObject({ id, amount_paise: 500000 });
    expect((await viewOf(c)).waiting.offer).toBe('offered');

    // Other keys take the yes back, and the terms with it.
    await saveKeys('live');
    expect((await owner(c, 'GET')).body.waiting).toBeNull();
    expect((await approve()).status).toBe(409);
    await setLive(true);
    expect((await approve()).body.page).toBe(PAGE);
  });

  it('ask the admin for a new date when the first charge is too near', async () => {
    await saveKeys('live');
    const c = await clinic();
    await sendFirst(c);
    // Two days pass before the yes.
    await s.control`ALTER TABLE clinic_autopays DISABLE TRIGGER clinic_autopays_rules`;
    await s.control`UPDATE clinic_autopays SET first_charge_on = ${addDays(today, 1)}
      WHERE clinic_id = ${c.clinicId} AND status = 'awaiting_approval'`;
    await s.control`ALTER TABLE clinic_autopays ENABLE TRIGGER clinic_autopays_rules`;
    await setLive(true);
    expect((await owner(c, 'GET')).body.waiting).toBeNull();
    expect((await viewOf(c)).waiting.offer).toBe('late');
    expect((await overview()).late).toContainEqual({
      clinic_id: c.clinicId,
      clinic_name: 'Test Clinic Setup',
    });
    await admin('POST', `/clinics/${c.clinicId}/autopay`, terms);
    expect((await owner(c, 'GET')).body.waiting).toMatchObject({
      first_charge_on: terms.first_charge_on,
    });
  });
});

describe('the set-up list', () => {
  it('keeps each tick for the account it was made for, and shows no key', async () => {
    const tick = (step: string, done = true) => admin('PUT', '/autopay/setup', { step, done });
    expect((await tick('webhook')).body.code).toBe('NO_KEYS');
    await saveKeys('test');
    for (const step of ['webhook', 'upi', 'upi_high', 'tried']) {
      expect((await tick(step)).status).toBe(200);
    }
    const done = { webhook: true, upi: true, upi_high: true, tried: 'ticked' };
    const seen = await overview();
    expect(seen.setup).toMatchObject({ environment: 'test', ...done });
    expect(seen.setup.webhook_url).toMatch(/^https?:\/\/.+\/api\/public\/autopay\/webhook$/);
    expect(JSON.stringify(seen)).not.toMatch(/made-up-secret|MADEUP/);

    await saveKeys('live');
    expect((await overview()).setup).toMatchObject({
      environment: 'live',
      webhook: false,
      upi: false,
      upi_high: false,
      tried: 'ticked',
    });
    await tick('tried', false);
    expect((await overview()).setup.tried).toBeNull();
  });
});

describe('the keys', () => {
  it('tells refused, unreachable, unreadable and test keys next to real data apart', async () => {
    expect(await overview()).toMatchObject({ connection: 'none', keys_state: null });
    await saveKeys('live');
    answers = 401;
    ways.length = 0;
    expect(await overview()).toMatchObject({ connection: 'live_off', keys_state: 'refused' });
    expect(ways).toEqual([RELAY, RELAY]);
    answers = 'down';
    expect((await overview()).keys_state).toBe('unreachable');
    answers = 200;
    expect((await overview()).keys_state).toBe('ok');
    asked.length = 0;
    await overview();
    expect(asked).toEqual([]); // Good keys are not asked about at every visit.

    await saveKeys('test');
    await s.control`UPDATE system_settings SET data_mode = 'real'`;
    expect(await overview()).toMatchObject({ connection: 'test_with_real', keys_state: 'ok' });
    await s.control`UPDATE system_settings SET data_mode = 'synthetic'`;
    await s.control`UPDATE provider_configs SET secret_enc = 'v1.made.up', version = version + 1
      WHERE kind = 'payments'`;
    expect(await overview()).toMatchObject({ connection: 'problem', keys_state: null });
  });

  it('are checked by the hourly job, also while real money is off', async () => {
    await saveKeys('live');
    expect((await overview()).keys_state).toBe('ok');
    const c = await clinic();
    answers = 403;
    await run();
    expect((await viewOf(c)).keys_state).toBe('refused');
    answers = 200;
    await run();
    expect((await viewOf(c)).keys_state).toBe('ok');
  });
});
