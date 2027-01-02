import { createHmac, randomUUID } from 'node:crypto';
import { createDb } from '@clinic-os/db/client';
import { istToday } from '@clinic-os/db/deals';
import {
  asRole,
  attempt,
  buildWorld,
  CONTROL_APP_URL,
  makeClinic,
  openStack,
  type ClinicWorld,
  type World,
} from '@clinic-os/db/testing';
import {
  AutopayError,
  createFakeAutopayProvider,
  createFakeCompany,
  type AutopayProvider,
} from '@clinic-os/station/autopay';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { registerAutopayRoutes } from './admin/autopay';
import type { AdminRouter } from './admin/shared';
import type { AuthRouteVariables } from './auth-routes';
import { addDays, runAutopayJob } from './autopay-job';
import { registerAutopayPublicRoutes } from './autopay-webhook-routes';
import { registerOnlinePaymentRoutes } from './online-payment-routes';

/*
 * T-113 against the real control database, with a stand-in payment company that follows the same
 * rules as a real one. No money moves. The database keeps its own clock, so a charge is made
 * "due" by moving the company's day on.
 */

const s = openStack();
const controlDb = s.orm('controlApp');
const today = istToday();
const FIRST = addDays(today, 3);
const company = createFakeCompany({ webhookSecret: 'test-only-webhook-secret' });
const provider = createFakeAutopayProvider(company);
let connected = true;
let w: World;
let app: Hono<{ Variables: AuthRouteVariables }>;
/** Who is asking: the Super Admin, or a person of one clinic. */
let who: { id: string; clinic?: ClinicWorld; role?: 'owner' | 'doctor' };

beforeAll(async () => {
  w = await buildWorld(s);
  app = new Hono<{ Variables: AuthRouteVariables }>();
  app.use(async (c, next) => {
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
      activeRole: who.role ?? null,
      totp_verified_at: new Date().toISOString(),
    } as never);
    c.set('dbs', { control: { db: controlDb } } as never);
    c.set(
      'integrationRegistry' as never,
      { resolveAutopayProvider: async () => ({ provider }) } as never,
    );
    c.set(
      'integrationsSnapshot' as never,
      { configs: connected ? [{ kind: 'payments', enabled: true, settings: {} }] : [] } as never,
    );
    await next();
  });
  registerAutopayRoutes(app as unknown as AdminRouter, {
    emit: async () => undefined,
    getEncryptionKey: () => undefined,
    getEnv: () => ({}),
  });
  registerAutopayPublicRoutes(app as never, {
    getEnv: () => ({ WEB_ORIGIN: 'https://web.example.test' }),
  });
  registerOnlinePaymentRoutes(app as never, {
    getEnv: () => ({ WEB_ORIGIN: 'https://web.example.test' }),
  });
});
beforeEach(() => {
  connected = true;
  Object.assign(company, { nextFailure: null, down: false, approvesAtOnce: true });
  company.today = () => today;
});
afterAll(async () => {
  await s.end();
});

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
  who = { id: c.ownerId, clinic: c, role: 'owner' };
  return call(method, `/api/owner/autopay${path}`, body);
};

let n = 200;
/** A clinic that pays 5,000 rupees a month from FIRST. */
async function clinic(): Promise<ClinicWorld> {
  const c = await makeClinic(s, 'Autopay', (n += 1));
  await s.control`UPDATE clinic_deals SET amount_paise = 500000, billing_period = 'monthly',
      starts_on = ${FIRST}, created_at = now() - interval '1 day',
      effective_from = now() - interval '1 day', renews_on = NULL, trial_ends_on = NULL,
      setup_fee_paise = 0, discount_paise = 0, discount_ends_on = NULL
    WHERE clinic_id = ${c.clinicId}`;
  return c;
}
const TERMS = {
  amount_paise: 500000,
  max_paise: 800000,
  billing_period: 'monthly',
  first_charge_on: FIRST,
  ends_on: null as string | null,
};
const propose = (c: ClinicWorld, change: Partial<typeof TERMS> = {}) =>
  admin('POST', `/clinics/${c.clinicId}/autopay`, { ...TERMS, ...change });
const adminView = async (c: ClinicWorld) =>
  (await admin('GET', `/clinics/${c.clinicId}/autopay`)).body;
const approve = async (c: ClinicWorld, method = 'card') => {
  const { body } = await owner(c, 'GET');
  return owner(c, 'POST', '/approve', { autopay_id: body.waiting.id, phone: '9000000000', method });
};
const setStatus = async (c: ClinicWorld, action: string) => {
  const { current, waiting } = await adminView(c);
  return admin('POST', `/clinics/${c.clinicId}/autopay/${(current ?? waiting).id}/status`, {
    action,
  });
};
const env = { CONTROL_DATABASE_URL: CONTROL_APP_URL } as never;
/** The job's minute, on the same India day as `today`: the clock's own hour can be the day before. */
const JOB_TIME = Date.parse(`${today}T06:07:00Z`);
const run = () => runAutopayJob(env, JOB_TIME, { provider });
const active = async () => {
  const c = await clinic();
  await propose(c);
  await approve(c);
  return c;
};
/** Approved, with nothing booked yet. */
const quiet = async () => {
  const c = await clinic();
  const ref = `soma-${randomUUID()}`;
  company.mandates.set(ref, { state: 'active', maxPaise: 800000, charges: new Map() });
  await s.control`INSERT INTO clinic_autopays (clinic_id, provider, live, amount_paise, max_paise,
      billing_period, first_charge_on, status, mandate_ref, approved_at)
    VALUES (${c.clinicId}, 'fake', false, 500000, 800000, 'monthly', ${FIRST}, 'active', ${ref}, now())`;
  return c;
};
const charges = (c: ClinicWorld) => s.control<
  { id: string; status: string; amount_paise: number; charge_on: Date; reason: string | null }[]
>`SELECT id, status, amount_paise, charge_on, reason FROM clinic_autopay_charges
   WHERE clinic_id = ${c.clinicId} AND period_from > '2021-01-01' ORDER BY period_from`;
const payments = (c: ClinicWorld) =>
  s.control<
    { id: string; amount_paise: number; method: string; note: string | null }[]
  >`SELECT id, amount_paise, method, note FROM clinic_payments WHERE clinic_id = ${c.clinicId}`;
const refOf = async (c: ClinicWorld) =>
  (
    await s.control<{ ref: string }[]>`SELECT mandate_ref AS ref FROM clinic_autopays
      WHERE clinic_id = ${c.clinicId} AND mandate_ref IS NOT NULL ORDER BY created_at DESC LIMIT 1`
  )[0]?.ref ?? '';
const actions = async (c: ClinicWorld) =>
  (
    await s.control<{ action: string }[]>`SELECT action FROM platform_audit_events
      WHERE target = ${`clinic:${c.clinicId}`} AND action LIKE 'autopay.%' ORDER BY created_at, id`
  ).map((r) => r.action);
const mandateOf = (ref: string) => {
  const mandate = company.mandates.get(ref);
  if (!mandate) throw new Error('the company does not know this approval');
  return mandate;
};
/** A message as the company sends it. */
const message = (ref: string | null, change: { secret?: string; extra?: object } = {}) => {
  const raw = JSON.stringify({ ...(ref ? { ref } : {}), ...change.extra });
  const signature = createHmac('sha256', change.secret ?? company.webhookSecret)
    .update(raw)
    .digest('base64');
  return app.request('/api/public/autopay/webhook', {
    method: 'POST',
    headers: { 'x-webhook-signature': signature },
    body: raw,
  });
};

describe('approval', () => {
  it('starts from the deal, and nothing is charged before the clinic approves', async () => {
    const c = await clinic();
    expect((await adminView(c)).deal).toEqual({
      amount_paise: 500000,
      max_paise: 500000,
      billing_period: 'monthly',
      first_charge_on: FIRST,
    });
    expect((await propose(c)).status).toBe(201);
    await run();
    expect(await charges(c)).toEqual([]);

    const seen = (await owner(c, 'GET')).body;
    expect(seen.current).toBeNull();
    expect(seen.waiting).toMatchObject({ ...TERMS, status: 'awaiting_approval' });

    expect(await approve(c)).toMatchObject({ status: 200, body: { page: null } });
    expect((await owner(c, 'GET')).body).toMatchObject({
      waiting: null,
      current: { status: 'active' },
      upcoming: { charge_on: FIRST, amount_paise: 500000 },
    });
    expect(await actions(c)).toEqual(['autopay.created', 'autopay.approved']);
  });

  it('waits for the bank, goes on with the same approval, and can start over', async () => {
    company.approvesAtOnce = false;
    const c = await clinic();
    await propose(c);
    const first = await approve(c);
    expect(first.body.page).toMatch(/^https:\/\/practice\.invalid\/soma-/);
    const ref = await refOf(c);
    expect((await approve(c)).body.page).toBe(first.body.page);
    expect((await owner(c, 'GET')).body.waiting.status).toBe('approving');

    // The clinic said no on the page: the same terms can be approved with a new approval.
    mandateOf(ref).state = 'ended';
    expect((await approve(c)).body.page).toContain('/soma-');
    expect(await refOf(c)).not.toBe(ref);
    mandateOf(await refOf(c)).state = 'active';
    expect((await owner(c, 'GET')).body.current.status).toBe('active');
  });

  it('takes a card only, until a Super Admin says that UPI Autopay is on', async () => {
    const c = await clinic();
    await propose(c);
    expect((await owner(c, 'GET')).body.waiting.methods).toEqual(['card']);
    expect((await approve(c, 'upi')).status).toBe(409);
    await s.control`INSERT INTO provider_configs (kind, provider_id, enabled, settings, secret_enc)
      VALUES ('payments', 'razorpay', true, '{"environment":"test"}', 'made-up')`;
    try {
      const tick = (done: boolean) => admin('PUT', '/autopay/setup', { step: 'upi', done });
      expect((await tick(true)).status).toBe(200);
      expect((await owner(c, 'GET')).body.waiting.methods).toEqual(['card', 'upi']);
      expect((await approve(c, 'upi')).status).toBe(200);
      // Above ₹25,000 UPI can't hold an approval whose amount may change.
      const big = await clinic();
      await propose(big, { max_paise: 2_500_001 });
      expect((await owner(big, 'GET')).body.waiting.methods).toEqual(['card']);
      await tick(false);
    } finally {
      await s.control`DELETE FROM provider_configs WHERE kind = 'payments'`;
    }
  });

  it('comes back to our own address', async () => {
    who = { id: w.superAdminId };
    const back = await app.request('/api/public/autopay/return?to=https://other.example', {
      method: 'POST',
    });
    expect([back.status, back.headers.get('location')]).toEqual([
      303,
      'https://web.example.test/docks',
    ]);
  });

  it('keeps the old terms in use until the new ones are approved', async () => {
    const c = await active();
    const old = await refOf(c);
    const id = (await adminView(c)).current.id;
    const more = { amount_paise: 900000 };
    expect(await admin('PUT', `/clinics/${c.clinicId}/autopay/${id}`, more)).toMatchObject({
      status: 409,
      body: { code: 'NEEDS_APPROVAL' },
    });
    await admin('PUT', `/clinics/${c.clinicId}/autopay/${id}`, { amount_paise: 700000 });
    // The running period already has its charge, so the new terms start after it.
    const { first_charge_on } = (await adminView(c)).deal;
    expect(first_charge_on > FIRST).toBe(true);
    await propose(c, { amount_paise: 900000, max_paise: 900000, first_charge_on });
    expect(await adminView(c)).toMatchObject({
      current: { amount_paise: 700000, status: 'active' },
      waiting: { amount_paise: 900000 },
    });
    await approve(c);
    expect(await adminView(c)).toMatchObject({
      current: { amount_paise: 900000, status: 'active' },
      waiting: null,
    });
    // What was announced under the old terms still runs; then the old approval is given back.
    await run();
    expect((await charges(c)).map((x) => x.status)).toEqual(['scheduled']);
    company.today = () => FIRST;
    await run();
    expect((await charges(c)).map((x) => x.status)).toEqual(['paid']);
    expect(company.mandates.get(old)?.state).toBe('ended');
  });

  it('replaces terms that were still waiting, and refuses a first charge that is too soon', async () => {
    const c = await clinic();
    await propose(c);
    await propose(c, { amount_paise: 400000 });
    expect((await adminView(c)).waiting.amount_paise).toBe(400000);
    expect(await propose(c, { first_charge_on: addDays(today, 2) })).toMatchObject({
      status: 409,
      body: { code: 'TOO_EARLY', earliest: FIRST },
    });
    expect((await propose(c, { max_paise: 100 })).status).toBe(400);
    connected = false;
    expect((await propose(c)).body.code).toBe('NOT_CONNECTED');
  });

  it('is only for the owner, and only for the own clinic', async () => {
    const [a, b] = [await clinic(), await clinic()];
    await propose(a);
    await propose(b);
    const theirs = (await owner(b, 'GET')).body.waiting.id;
    const steal = { autopay_id: theirs, phone: '9000000000', method: 'card' };
    expect((await owner(a, 'POST', '/approve', steal)).status).toBe(409);
    expect((await owner(a, 'GET')).body.waiting.id).not.toBe(theirs);
    who = { id: a.doctorId, clinic: a, role: 'doctor' };
    for (const [method, path] of [
      ['GET', ''],
      ['POST', '/approve'],
      ['POST', '/stop'],
    ] as const) {
      expect(
        (await call(method, `/api/owner/autopay${path}`, method === 'POST' ? {} : undefined))
          .status,
      ).toBe(403);
    }
    expect((await adminView(b)).waiting.status).toBe('awaiting_approval');
  });
});

describe('charges', () => {
  it('announces a charge days ahead, then writes one payment, however often it runs', async () => {
    const c = await active();
    await run();
    await run();
    const [charge, ...rest] = await charges(c);
    expect(rest).toEqual([]);
    expect(charge).toMatchObject({ status: 'scheduled', amount_paise: 500000 });
    expect((await owner(c, 'GET')).body.upcoming).toEqual({
      charge_on: FIRST,
      amount_paise: 500000,
      period_from: FIRST,
    });
    expect(await payments(c)).toEqual([]);

    company.today = () => FIRST;
    await Promise.all([run(), run(), message(await refOf(c)), message(await refOf(c))]);
    expect((await charges(c)).map((x) => x.status)).toEqual(['paid']);
    expect(await payments(c)).toMatchObject([
      { amount_paise: 500000, method: 'autopay', note: 'Practice charge. No money was taken.' },
    ]);
  });

  it('books a period once when jobs run side by side', async () => {
    const c = await quiet();
    const [row] = await s.control<{ id: string }[]>`
      SELECT id FROM clinic_autopays WHERE clinic_id = ${c.clinicId} AND status = 'active'`;
    const to = addDays(FIRST, 28);
    const handles = Array.from({ length: 6 }, () => createDb(CONTROL_APP_URL, { max: 1 }));
    try {
      const booked = await Promise.all(
        handles.map(
          ({ sql }, i) => sql<{ id: string | null }[]>`
            SELECT app.autopay_plan(${row?.id ?? ''}::uuid, ${i % 2 ? FIRST : addDays(FIRST, 1)}::date,
              ${to}::date, ${addDays(FIRST, 1)}::date, 500000, false) AS id`,
        ),
      );
      expect(booked.filter(([x]) => x?.id)).toHaveLength(1);
    } finally {
      await Promise.all(handles.map((h) => h.sql.end()));
    }
    await Promise.all([run(), run(), run()]);
    expect(await charges(c)).toHaveLength(1);
  });

  it('asks only for what is still owed', async () => {
    const c = await quiet();
    await s.control`INSERT INTO clinic_payments (clinic_id, amount_paise, paid_on, method, created_by)
      VALUES (${c.clinicId}, 200000, ${today}, 'cash', ${w.superAdminId})`;
    // The deal starts on FIRST, so this money counts for it.
    await run();
    expect((await charges(c)).map((x) => x.amount_paise)).toEqual([300000]);
  });

  it('calls a charge off when the clinic has paid another way', async () => {
    const c = await active();
    await run();
    await s.control`INSERT INTO clinic_payments (clinic_id, amount_paise, paid_on, method, created_by)
      VALUES (${c.clinicId}, 500000, ${today}, 'cash', ${w.superAdminId})`;
    await run();
    expect((await charges(c)).map((x) => x.status)).toEqual(['cancelled']);
    company.today = () => FIRST;
    await run();
    expect(await payments(c)).toHaveLength(1);
  });

  it('shows a failed charge, writes no payment and leaves the clinic on', async () => {
    const c = await active();
    await run();
    Object.assign(company, { nextFailure: 'low_balance', today: () => FIRST });
    await run();
    expect(await charges(c)).toMatchObject([{ status: 'failed', reason: 'low_balance' }]);
    expect(await payments(c)).toEqual([]);
    const [sub] = await s.control`
      SELECT status FROM clinic_subscriptions WHERE clinic_id = ${c.clinicId}`;
    expect(sub?.status).toBe('active');
    await run();
    expect(await charges(c)).toHaveLength(1);
    expect(await actions(c)).toContain('autopay.charge_failed');
  });

  describe('at a company that waits to be told to take the money', () => {
    /** The charge has come due there, and nothing but `collectCharge` takes it. */
    const waits = (change: Partial<AutopayProvider> = {}) => {
      const taken: string[] = [];
      const waiting: AutopayProvider = {
        ...provider,
        getCharge: async (ref, id) => company.mandates.get(ref)?.charges.get(id) ?? null,
        collectCharge: async (_, id) => void taken.push(id),
        ...change,
      };
      const go = () => runAutopayJob(env, JOB_TIME, { provider: waiting });
      return { taken, go };
    };
    const down = async () => {
      throw new AutopayError('unavailable');
    };

    it('takes it', async () => {
      const c = await active();
      const { taken, go } = waits();
      await go();
      expect(taken).toContain((await charges(c))[0]?.id);
    });

    it('never takes it from a clinic that stopped or paid, also if it can’t be called off', async () => {
      const [stopped, paid] = [await active(), await active()];
      await run();
      company.down = true;
      await owner(stopped, 'POST', '/stop');
      company.down = false;
      await s.control`INSERT INTO clinic_payments (clinic_id, amount_paise, paid_on, method, created_by)
        VALUES (${paid.clinicId}, 500000, ${today}, 'cash', ${w.superAdminId})`;
      const { taken, go } = waits({ cancelCharge: down });
      await go();
      for (const c of [stopped, paid]) {
        expect(taken).not.toContain((await charges(c))[0]?.id);
        expect((await charges(c)).map((x) => x.status)).toEqual(['scheduled']);
      }
    });

    it('takes nothing while a payment by the clinic itself can’t be read', async () => {
      const c = await active();
      await run();
      await s.control`INSERT INTO clinic_online_payments (clinic_id, provider, live, amount_paise)
        VALUES (${c.clinicId}, 'fake', false, 500000)`;
      const unread = waits({ getPayment: down });
      await unread.go();
      expect(unread.taken).not.toContain((await charges(c))[0]?.id);
      const read = waits();
      await read.go();
      expect(read.taken).toContain((await charges(c))[0]?.id);
    });
  });

  it('charges nothing it could not announce in time', async () => {
    const c = await quiet();
    company.down = true;
    await run();
    expect(await charges(c)).toEqual([]);
    const { id } = (await adminView(c)).current;
    await expect(
      s.controlApp`SELECT app.autopay_plan(${id}::uuid, ${FIRST}::date, ${addDays(FIRST, 28)}::date,
        ${addDays(today, 1)}::date, 100, false)`,
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('stopping', () => {
  it('pauses, resumes and ends from the admin, with a history of each', async () => {
    const c = await active();
    await run();
    expect(await setStatus(c, 'pause')).toMatchObject({ status: 200, body: { confirmed: true } });
    expect((await charges(c)).map((x) => x.status)).toEqual(['cancelled']);
    expect((await setStatus(c, 'pause')).status).toBe(409);
    expect((await setStatus(c, 'resume')).status).toBe(200);
    expect((await setStatus(c, 'cancel')).body.confirmed).toBe(true);
    expect(company.mandates.get(await refOf(c))?.state).toBe('ended');
    expect(await adminView(c)).toMatchObject({ current: null, last_end: { reason: 'admin' } });
    expect((await actions(c)).filter((a) => /paused|resumed|cancelled$/.test(a))).toEqual([
      'autopay.paused',
      'autopay.charge_cancelled',
      'autopay.resumed',
      'autopay.cancelled',
    ]);
  });

  it('ends when the clinic stops it here, also if the company cannot be reached yet', async () => {
    const c = await active();
    await run();
    company.down = true;
    expect(await owner(c, 'POST', '/stop')).toMatchObject({
      status: 200,
      body: { confirmed: false },
    });
    expect((await owner(c, 'GET')).body).toMatchObject({ current: null, stopped_by: 'clinic' });
    company.down = false;
    await run();
    expect(company.mandates.get(await refOf(c))?.state).toBe('ended');
    expect((await charges(c)).map((x) => x.status)).toEqual(['cancelled']);
  });

  it('shows a pause and a stop made at the bank', async () => {
    const c = await active();
    const mandate = mandateOf(await refOf(c));
    mandate.state = 'paused';
    await message(await refOf(c));
    expect((await adminView(c)).current).toMatchObject({ status: 'paused', paused_by: 'clinic' });
    expect((await setStatus(c, 'resume')).status).toBe(409);
    mandate.state = 'active';
    await message(await refOf(c));
    expect((await adminView(c)).current.status).toBe('active');
    mandate.state = 'ended';
    await message(await refOf(c));
    expect(await adminView(c)).toMatchObject({ current: null, last_end: { reason: 'clinic' } });
  });
});

describe('messages from the payment company', () => {
  it('refuses a forged message, and believes nothing written in a real one', async () => {
    const c = await active();
    await run();
    const ref = await refOf(c);
    const forged = await message(ref, { secret: 'wrong' });
    expect([forged.status, await forged.text()]).toEqual([403, '']);
    const unsigned = await app.request('/api/public/autopay/webhook', {
      method: 'POST',
      body: '{}',
    });
    expect(unsigned.status).toBe(403);

    const lie = await message(ref, { extra: { status: 'SUCCESS', payment_amount: 1 } });
    expect(lie.status).toBe(200);
    expect((await charges(c)).map((x) => x.status)).toEqual(['scheduled']);
    expect(await payments(c)).toEqual([]);
    expect((await message(`soma-${randomUUID()}`)).status).toBe(200);
  });
});

describe('paying by oneself', () => {
  const pay = (c: ClinicWorld, method = 'GET', amount_paise = 500000) => {
    who = { id: c.ownerId, clinic: c, role: 'owner' };
    return call(method, '/api/owner/pay', method === 'GET' ? undefined : { amount_paise });
  };
  const made = (c: ClinicWorld) =>
    s.control<{ id: string; status: string; amount_paise: number }[]>`
      SELECT id, status, amount_paise FROM clinic_online_payments
       WHERE clinic_id = ${c.clinicId} AND amount_paise > 100 ORDER BY created_at`;
  const settle = (id: string) => {
    const known = company.payments.get(id);
    if (!known) throw new Error('the company does not know this payment');
    Object.assign(known, { status: 'paid', reference: 'x', paidOn: today });
  };

  it('shows what is owed, makes one payment of two clicks, and writes it once', async () => {
    company.approvesAtOnce = false;
    const c = await clinic();
    expect((await pay(c)).body).toMatchObject({
      due: { amount_paise: 500000, due_on: FIRST, late: false },
      practice: true,
      last_paid: null,
    });
    const both = await Promise.all([pay(c, 'POST'), pay(c, 'POST')]);
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    const [one, ...rest] = await made(c);
    expect(rest).toEqual([]);
    const id = one?.id ?? '';

    // A forged message says nothing, and a real one only makes us look.
    const forged = await message(null, { secret: 'wrong', extra: { paymentId: id } });
    expect(forged.status).toBe(403);
    await message(null, { extra: { paymentId: id, status: 'paid' } });
    expect(await payments(c)).toEqual([]);

    settle(id);
    const seen = () => message(null, { extra: { paymentId: id } });
    await Promise.all([seen(), seen(), run(), pay(c)]);
    expect(await payments(c)).toMatchObject([{ amount_paise: 500000, method: 'online' }]);
    expect((await pay(c)).body).toMatchObject({
      last_paid: { amount_paise: 500000, on: today },
    });
  });

  it('is found by the hourly job when nobody comes back and no message arrives', async () => {
    company.approvesAtOnce = false;
    const c = await clinic();
    await pay(c, 'POST');
    settle((await made(c))[0]?.id ?? '');
    await run();
    expect(await payments(c)).toMatchObject([{ amount_paise: 500000, method: 'online' }]);
  });

  it('writes the amount that came in, so that the rest stays owed', async () => {
    company.approvesAtOnce = false;
    const c = await clinic();
    await pay(c, 'POST');
    const id = (await made(c))[0]?.id ?? '';
    settle(id);
    Object.assign(company.payments.get(id) ?? {}, { amountPaise: 200000 });
    await run();
    expect(await payments(c)).toMatchObject([{ amount_paise: 200000, method: 'online' }]);
    expect((await pay(c)).body.due.amount_paise).toBe(300000);
  });

  it('never puts away a real payment that the keys in use can’t show', async () => {
    const c = await clinic();
    await s.control`INSERT INTO clinic_online_payments (clinic_id, provider, live, amount_paise)
      VALUES (${c.clinicId}, 'razorpay', true, 500000)`;
    expect((await pay(c, 'POST')).body.code).toBe('NOT_CONNECTED');
    expect(await made(c)).toMatchObject([{ status: 'open' }]);
  });

  it('asks for the new amount when what is owed has changed, and closes the old page', async () => {
    company.approvesAtOnce = false;
    const c = await clinic();
    await pay(c, 'POST');
    await s.control`INSERT INTO clinic_payments (clinic_id, amount_paise, paid_on, method, created_by)
      VALUES (${c.clinicId}, 200000, ${today}, 'cash', ${w.superAdminId})`;
    expect((await pay(c, 'POST')).body.code).toBe('CHANGED');
    expect((await pay(c)).body.due.amount_paise).toBe(300000);
    expect((await pay(c, 'POST', 300000)).status).toBe(200);
    expect(await made(c)).toMatchObject([
      { status: 'closed', amount_paise: 500000 },
      { status: 'open', amount_paise: 300000 },
    ]);
    const [old] = await made(c);
    expect(company.payments.get(old?.id ?? '')?.status).toBe('closed');
  });

  it('keeps a new clinic closed until the company says that the money came in (T-188)', async () => {
    company.approvesAtOnce = false;
    const c = await clinic();
    await s.control`INSERT INTO clinics_to_pay (clinic_id, agreed_at) VALUES (${c.clinicId}, now())`;
    const closed = async () =>
      (await s.control`SELECT app.clinic_is_stopped(${c.clinicId}) AS yes`)[0]?.yes;
    expect((await pay(c)).body).toMatchObject({ waiting: true, started: false });

    // They open the payment page and come back without paying, again and again.
    expect((await pay(c, 'POST')).status).toBe(200);
    for (let i = 0; i < 3; i += 1) {
      expect((await pay(c)).body).toMatchObject({ waiting: true, started: true, last_paid: null });
      await run();
      expect(await closed()).toBe(true);
    }
    // The company can't be asked: still closed.
    company.down = true;
    expect((await pay(c)).body.waiting).toBe(true);
    company.down = false;
    expect(await closed()).toBe(true);

    settle((await made(c))[0]?.id ?? '');
    expect((await pay(c)).body).toMatchObject({
      waiting: false,
      started: false,
      last_paid: { amount_paise: 500000 },
    });
    expect(await closed()).toBe(false);
  });

  it('always has something to pay for a new clinic, also when its deal starts later', async () => {
    const c = await clinic();
    await s.control`INSERT INTO clinics_to_pay (clinic_id, agreed_at) VALUES (${c.clinicId}, now())`;
    await s.control`UPDATE clinic_deals SET effective_from = now() + interval '5 days'
      WHERE clinic_id = ${c.clinicId}`;
    expect((await pay(c)).body).toMatchObject({ waiting: true, due: { amount_paise: 500000 } });
  });

  it('leaves the next bill to autopay once that is on', async () => {
    expect((await pay(await active())).body.due).toBeNull();
  });

  it('is for the owner only, and hidden without a connection', async () => {
    const c = await clinic();
    who = { id: c.doctorId, clinic: c, role: 'doctor' };
    expect((await call('GET', '/api/owner/pay')).status).toBe(403);
    expect((await call('POST', '/api/owner/pay', { amount_paise: 500000 })).status).toBe(403);
    connected = false;
    expect((await pay(c)).body.due).toBeNull();
    expect((await pay(c, 'POST')).body.code).toBe('NOT_CONNECTED');
    expect(await made(c)).toEqual([]);
  });

  it('can’t be written as paid by hand', async () => {
    company.approvesAtOnce = false;
    const c = await clinic();
    await pay(c, 'POST');
    for (const userId of [c.ownerId, w.superAdminId]) {
      const clinicId = userId === c.ownerId ? c.clinicId : null;
      await asRole(s.controlApp, { userId, clinicId }, async (q) => {
        for (const text of [
          `UPDATE clinic_online_payments SET status = 'paid' WHERE clinic_id = $1`,
          `INSERT INTO clinic_payments (clinic_id, amount_paise, paid_on, method, created_by)
             VALUES ($1, 100, '2026-12-01', 'online', app.current_user_id())`,
        ]) {
          const res = await attempt(q, text, [c.clinicId]);
          expect([text, res.ok]).toEqual([text, false]);
        }
      });
    }
  });
});

describe('the daily check', () => {
  it('writes money a lost message never told us about, and lists what still differs', async () => {
    const c = await active();
    await run();
    const mandate = mandateOf(await refOf(c));
    mandate.charges.set('not-ours', {
      status: 'paid',
      amountPaise: 12300,
      chargeOn: today,
      reference: 'x',
      paidOn: today,
      reason: null,
    });
    await s.control`UPDATE autopay_live SET last_check_on = NULL`;
    await run();
    expect((await adminView(c)).differences).toMatchObject([
      { kind: 'unknown_charge', ours_paise: null, theirs_paise: 12300 },
    ]);
    expect((await admin('GET', '/autopay')).body).toMatchObject({
      last_check_on: today,
      differences: expect.arrayContaining([
        { clinic_id: c.clinicId, clinic_name: 'Test Clinic Autopay', count: 1 },
      ]),
    });
    mandate.charges.delete('not-ours');
    await s.control`UPDATE autopay_live SET last_check_on = NULL`;
    await run();
    expect((await adminView(c)).differences).toEqual([]);
  });
});

describe('the database itself', () => {
  it('lets nobody approve, book or pay by hand', async () => {
    const c = await clinic();
    await propose(c);
    const tries: [string, unknown[]][] = [
      [
        `UPDATE clinic_autopays SET status = 'active' WHERE clinic_id = $1 AND status = 'awaiting_approval'`,
        [c.clinicId],
      ],
      [`UPDATE clinic_autopays SET max_paise = 1000000 WHERE clinic_id = $1`, [c.clinicId]],
      [
        `INSERT INTO clinic_autopay_charges (clinic_id, autopay_id, period_from, period_to, charge_on, amount_paise, status)
        SELECT clinic_id, id, first_charge_on, first_charge_on + 30, first_charge_on, 100, 'planned'
          FROM clinic_autopays WHERE clinic_id = $1 AND status = 'awaiting_approval'`,
        [c.clinicId],
      ],
      [
        `INSERT INTO clinic_payments (clinic_id, amount_paise, paid_on, method, created_by)
        VALUES ($1, 100, '2026-12-01', 'autopay', app.current_user_id())`,
        [c.clinicId],
      ],
    ];
    await asRole(s.controlApp, { userId: w.superAdminId, clinicId: null }, async (q) => {
      for (const [text, values] of tries) {
        const res = await attempt(q, text, values);
        expect([text, res.ok]).toEqual([text, false]);
      }
    });
  });
});
