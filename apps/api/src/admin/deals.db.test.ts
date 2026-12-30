import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { withClinic, withUser } from '@clinic-os/db/client';
import { currentDeals, dealMonthlyPaise, dealPeriodPaise, istToday } from '@clinic-os/db/deals';
import { asRole, attempt, buildWorld, openStack, type World } from '@clinic-os/db/testing';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthRouteVariables } from '../auth-routes';
import { registerCatalogRoutes } from './catalog';
import { registerClinicsRoutes } from './clinics';
import { registerClinicSubscriptionRoutes } from './clinic-subscription';
import { registerOverviewRoutes } from './overview';
import { registerPaymentsRoutes } from './payments';
import { registerRequestsRoutes } from './requests';
import type { AdminRouter } from './shared';

/*
 * T-094: each clinic's own deal. The routes run with a ready-made Super Admin session (sign-in and
 * levels are covered in access.db.test.ts) against the real control database as clinic_app.
 */

const s = openStack();
const controlDb = s.orm('controlApp');
let w: World;
let app: Hono<{ Variables: AuthRouteVariables }>;

beforeAll(async () => {
  w = await buildWorld(s);
  app = new Hono<{ Variables: AuthRouteVariables }>();
  app.use(async (c, next) => {
    c.set('session', {
      user: {
        id: w.superAdminId,
        email: 'sa@example.test',
        full_name: 'Test Super Admin',
        is_super_admin: true,
        two_factor_enabled: true,
      },
      memberships: [],
      activeClinicId: null,
      activeRole: null,
      totp_verified_at: new Date().toISOString(),
    });
    c.set('dbs', { control: { db: controlDb } } as never);
    await next();
  });
  const router = app as AdminRouter;
  registerClinicSubscriptionRoutes(router, {
    emit: async () => undefined,
    getEncryptionKey: () => undefined,
    getEnv: () => ({}),
  });
  registerCatalogRoutes(router);
  registerClinicsRoutes(router);
  registerOverviewRoutes(router);
  registerPaymentsRoutes(router);
  registerRequestsRoutes(router, {
    emit: async () => undefined,
    getEncryptionKey: () => undefined,
    getEnv: () => ({}),
  });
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
const dealsPath = (clinicId: string) => `/api/admin/clinics/${clinicId}/deals`;
const newest = async (clinicId: string) =>
  (await call('GET', dealsPath(clinicId))).body.versions[0]?.version ?? 0;

const TERMS = {
  effective_on: null as string | null,
  template_plan_id: null,
  name: 'Own deal',
  billing_period: 'quarterly',
  amount_paise: 600000,
  gst: 'included',
  setup_fee_paise: 250000,
  discount_paise: 30000,
  discount_ends_on: '2099-01-31' as string | null,
  features: {
    'ambient-scribe': { addon_price_paise: 45000, limits: { consults: 600 } },
    'reception-queue': { addon_price_paise: null, limits: {} },
  } as Record<string, unknown>,
  trial_ends_on: null,
  starts_on: '2026-12-01',
  renews_on: '2027-03-01',
  notes: 'Agreed on the phone' as string | null,
};
const save = async (
  clinicId: string,
  change: Partial<typeof TERMS> & Record<string, unknown> = {},
) =>
  call('POST', dealsPath(clinicId), {
    ...TERMS,
    based_on_version: await newest(clinicId),
    ...change,
  });

/** What the clinic can use, as the clinic itself sees it. */
const access = async (c: World['a']) =>
  withClinic(controlDb, { userId: c.ownerId, clinicId: c.clinicId }, async (tx) => ({
    docks: await tx.execute(
      `SELECT d.id, app.has_dock('${c.clinicId}', d.id) AS enabled FROM docks d ORDER BY d.id`,
    ),
    limits: await tx.execute(
      `SELECT dock_id, limits FROM app.clinic_deal_features('${c.clinicId}') ORDER BY dock_id`,
    ),
  }));

const inDays = (n: number) => istToday(new Date(Date.now() + n * 86_400_000));

describe('the migration', () => {
  it('gives every clinic the features, limits and price it had, and changes nothing else', async () => {
    const read = async (name: string) =>
      readFile(
        new URL(`../../../../packages/db/migrations/control/${name}`, import.meta.url),
        'utf8',
      );
    const schema = await read('0016_clinic_deals.sql');
    // The backfill statement and function exactly as shipped, against plans of every kind.
    const backfill = /SELECT app\.copy_plan_to_first_deal\(c\.id[\s\S]*?\) s ON true;/.exec(schema);
    expect(backfill).not.toBeNull();

    await s.control
      .begin(async (q) => {
        const plan = randomUUID();
        await q`INSERT INTO plans (id, key, name, monthly_price_paise)
                VALUES (${plan}, ${`t094_${plan.slice(0, 8)}`}, 'Odd plan', 149900)`;
        await q`INSERT INTO plan_docks (plan_id, dock_id, meter_limits) VALUES
                (${plan}, 'ambient-scribe', '{"consults": 600, "audio_chunks": null, "odd": 1.5}'),
                (${plan}, 'billing', '{}')`;
        const clinics: Record<string, string> = {};
        await q`ALTER TABLE clinic_subscriptions DISABLE TRIGGER clinic_subscriptions_first_deal`;
        for (const state of [
          'active',
          'trialing',
          'ended',
          'future',
          'past_due',
          'cancelled',
          'none',
        ]) {
          const id = randomUUID();
          clinics[state] = id;
          await q`INSERT INTO clinics (id, name, slug, data_region)
                  VALUES (${id}, 'Test Clinic', ${`t094-${id}`}, 'ap-mumbai-1')`;
          await q`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source) VALUES
                  (${id}, 'billing', false, 'override'), (${id}, 'tv-board', true, 'override')`;
          if (state === 'none') continue;
          const status = ['ended', 'future'].includes(state) ? 'active' : state;
          const [from, to] = {
            trialing: ['-1 day', '10 days'],
            ended: ['-9 days', '-1 day'],
            future: ['5 days', null],
          }[state] ?? ['-1 day', null];
          await q`INSERT INTO clinic_subscriptions (clinic_id, plan_id, status, starts_at, ends_at)
                  VALUES (${id}, ${plan}, ${status}, now() + ${from ?? '0'}::interval,
                          now() + ${to ?? null}::interval)`;
        }
        // The rule as it was before this migration (control 0003), written out again.
        const oldRule = () => q`
          SELECT c.id AS clinic_id, d.id AS dock_id,
                 coalesce((SELECT o.enabled FROM clinic_dock_overrides o
                            WHERE o.clinic_id = c.id AND o.dock_id = d.id
                              AND (o.expires_at IS NULL OR o.expires_at > now())),
                          pd.dock_id IS NOT NULL) AS enabled,
                 coalesce(pd.meter_limits, '{}') AS limits
            FROM clinics c CROSS JOIN docks d
            LEFT JOIN clinic_subscriptions s ON s.clinic_id = c.id
                  AND s.status IN ('trialing', 'active') AND s.starts_at <= now()
                  AND (s.ends_at IS NULL OR s.ends_at > now())
            LEFT JOIN plan_docks pd ON pd.plan_id = s.plan_id AND pd.dock_id = d.id
           WHERE c.id IN ${q(Object.values(clinics))} ORDER BY c.id, d.id`;
        const before = await oldRule();
        await q.unsafe(backfill?.[0] ?? '');
        await q.unsafe('GRANT EXECUTE ON FUNCTION app.live_deal_features(uuid) TO CURRENT_USER');
        await q.unsafe('GRANT EXECUTE ON FUNCTION app.dock_enabled(uuid, text) TO CURRENT_USER');
        const after = await q`
          SELECT c.id AS clinic_id, d.id AS dock_id, app.dock_enabled(c.id, d.id) AS enabled,
                 coalesce((SELECT f.limits FROM app.live_deal_features(c.id) f
                            WHERE f.dock_id = d.id), '{}') AS limits
            FROM clinics c CROSS JOIN docks d
           WHERE c.id IN ${q(Object.values(clinics))} ORDER BY c.id, d.id`;
        // 1.5 was never a valid limit: feature access already read it as "no limit".
        // control/0036 intentionally turns off every dock (including overrides) for cancelled clinics.
        const cleaned = before.map((r) => ({
          ...r,
          enabled: r.clinic_id === clinics.cancelled ? false : r.enabled,
          limits: 'odd' in r.limits ? { ...r.limits, odd: null } : r.limits,
        }));
        expect([...after]).toEqual(cleaned);
        expect(before.filter((r) => r.enabled).length).toBeGreaterThan(Object.keys(clinics).length);

        const deals =
          await q`SELECT * FROM clinic_deals WHERE clinic_id IN ${q(Object.values(clinics))}`;
        expect(deals).toHaveLength(Object.keys(clinics).length);
        for (const d of deals) {
          const none = d.clinic_id === clinics.none;
          expect(d).toMatchObject({
            version: 1,
            billing_period: 'monthly',
            amount_paise: none ? 0 : 149900,
            discount_paise: 0,
            gst: 'none',
          });
          expect(d.trial_ends_on !== null).toBe(d.clinic_id === clinics.trialing);
        }
        throw new Error('rollback');
      })
      .catch((err: Error) => {
        if (err.message !== 'rollback') throw err;
      });
  });
});

describe('templates', () => {
  it('a new clinic gets a copy; editing or retiring the template never changes it', async () => {
    const created = await call('POST', '/api/admin/plans', {
      key: `t094_${randomUUID().slice(0, 8)}`,
      name: 'Test Template',
      monthly_price_paise: 99900,
      dock_ids: ['reception-queue', 'billing'],
    });
    const planId = created.body.plan.id as string;
    const clinicId = randomUUID();
    await s.control`INSERT INTO clinics (id, name, slug, data_region)
      VALUES (${clinicId}, 'Test Copy', ${`t094-${clinicId}`}, 'ap-mumbai-1')`;
    await s.control`INSERT INTO clinic_subscriptions (clinic_id, plan_id, status)
      VALUES (${clinicId}, ${planId}, 'active')`;
    const now = () => s.control`
      SELECT d.*, st.version AS sync, app.mirror_snapshot(${clinicId}) -> 'docks' AS docks
        FROM clinic_deals d JOIN clinic_sync_state st USING (clinic_id)
       WHERE d.clinic_id = ${clinicId}`;
    const before = await now();
    expect(before[0]).toMatchObject({
      amount_paise: 99900,
      gst: 'none',
      template_plan_id: planId,
    });
    expect(before[0]?.docks).toHaveLength(2);

    await call('PUT', `/api/admin/plans/${planId}/docks/billing`, { enabled: false });
    await call('PUT', `/api/admin/plans/${planId}/docks/analytics`, { enabled: true });
    await s.control`UPDATE plans SET monthly_price_paise = 1, active = false WHERE id = ${planId}`;
    expect(await now()).toEqual(before);

    const catalog = await call('GET', '/api/admin/catalog');
    const row = catalog.body.plans.find((p: { id: string }) => p.id === planId);
    expect(row.active_clinics_count).toBe(1);
  });
});

describe('the two billing features (T-143)', () => {
  const add = async (planDock: string) => {
    const plan = randomUUID();
    await s.control`INSERT INTO plans (id, key, name, monthly_price_paise)
                    VALUES (${plan}, ${`t143_${plan.slice(0, 8)}`}, 'Test plan', 100000)`;
    await s.control`INSERT INTO plan_docks (plan_id, dock_id) VALUES (${plan}, ${planDock})`;
    const created = await call('POST', '/api/admin/clinics', {
      name: `Test Billing Pair ${plan.slice(0, 8)}`,
      owner_email: `t143-${plan}@example.test`,
      plan_id: plan,
      starting_docks: ['fee-tally'],
    });
    expect(created.status).toBe(201);
    return { id: created.body.clinic.id as string, docks: created.body.enabled_docks as string[] };
  };
  const billingOf = (docks: string[]) => docks.filter((d) => d === 'billing' || d === 'fee-tally');

  it('a new clinic gets the one in its plan, and the ticked one only if the plan has none', async () => {
    expect(billingOf((await add('billing')).docks)).toEqual(['billing']);
    expect(billingOf((await add('reception-queue')).docks)).toEqual(['fee-tally']);
  });

  it('a deal with Billing replaces the Fee Tally the clinic started with, from its first day', async () => {
    const features = { billing: { addon_price_paise: null, limits: {} } };
    const now = await add('reception-queue');
    const saved = await save(now.id, { features });
    expect(saved.status).toBe(201);
    expect(billingOf(saved.body.enabled_docks as string[])).toEqual(['billing']);

    const later = await add('reception-queue');
    const planned = await save(later.id, { features, effective_on: inDays(3) });
    expect(billingOf(planned.body.enabled_docks as string[])).toEqual(['fee-tally']);
    const [ticked] = await s.control`
      SELECT expires_at FROM clinic_dock_overrides
       WHERE clinic_id = ${later.id} AND dock_id = 'fee-tally'`;
    expect(ticked?.expires_at).not.toBeNull();
  });
});

describe('a clinic’s deal', () => {
  it('a change is a new version with old and new values in the history; old versions stay', async () => {
    const c = w.a;
    const old = (await call('GET', dealsPath(c.clinicId))).body.versions[0];
    const res = await save(c.clinicId);
    expect(res.status).toBe(201);
    expect(res.body.enabled_docks).toEqual(
      expect.arrayContaining(['ambient-scribe', 'reception-queue']),
    );

    const { versions } = (await call('GET', dealsPath(c.clinicId))).body;
    expect(versions.map((v: { state: string }) => v.state)).toEqual(['current', 'past']);
    expect(versions[0]).toMatchObject({ ...withoutStart(TERMS), version: 2 });
    expect(versions[1]).toEqual({ ...old, state: 'past' });

    const [audit] = await s.control`
      SELECT actor_user_id, metadata FROM platform_audit_events
       WHERE action = 'clinic.deal_saved' AND target = ${`clinic:${c.clinicId}`}`;
    expect(audit?.actor_user_id).toBe(w.superAdminId);
    expect(audit?.metadata.before).toMatchObject({ version: 1, amount_paise: old.amount_paise });
    expect(audit?.metadata.after).toMatchObject({
      version: 2,
      amount_paise: 600000,
      has_notes: true,
    });
    expect(JSON.stringify(audit?.metadata)).not.toContain(TERMS.notes);
  });

  it('feature access and limits follow the deal', async () => {
    const a = await access(w.a);
    const on = a.docks.filter((d) => d.enabled).map((d) => d.id);
    // tv-board comes from the switchboard, not from the deal.
    expect(on).toEqual(['ambient-scribe', 'reception-queue', 'tv-board']);
    expect([...a.limits]).toEqual([
      { dock_id: 'ambient-scribe', limits: { consults: 600 } },
      { dock_id: 'reception-queue', limits: {} },
    ]);
  });

  it('a version for later waits, tells the patient database when to look again, and can be replaced', async () => {
    const c = w.b;
    await save(c.clinicId);
    const current = await access(c);
    const features = { 'reception-queue': { addon_price_paise: null, limits: {} } };
    expect((await save(c.clinicId, { effective_on: inDays(5), features })).status).toBe(201);
    expect(await access(c)).toEqual(current);

    const starts = new Date(`${inDays(5)}T00:00:00+05:30`).getTime();
    const snapshot = async () =>
      (await s.control`SELECT app.mirror_snapshot(${c.clinicId}) AS m`)[0]?.m;
    const m = await snapshot();
    expect(new Date(m.refresh_after).getTime()).toBe(starts);
    const ends = Object.fromEntries(
      m.docks.map((d: { dock_id: string; expires_at: string | null }) => [d.dock_id, d.expires_at]),
    );
    expect(new Date(ends['ambient-scribe']).getTime()).toBe(starts); // Not in the next version.
    expect(ends['reception-queue']).toBeNull();

    // Two days past the start: the planned version is in force.
    await s.control`UPDATE clinic_deals SET created_at = created_at - interval '7 days',
                           effective_from = effective_from - interval '7 days'
                     WHERE clinic_id = ${c.clinicId}`;
    expect((await access(c)).limits.map((l) => l.dock_id)).toEqual(['reception-queue']);

    // A later save from today replaces a change that was still waiting.
    await save(c.clinicId, { effective_on: inDays(9) });
    await save(c.clinicId, { name: 'Final' });
    const { versions } = (await call('GET', dealsPath(c.clinicId))).body;
    expect(versions.slice(0, 2).map((v: { state: string }) => v.state)).toEqual([
      'current',
      'replaced',
    ]);
    expect((await snapshot()).refresh_after).toBeNull();
  });

  it('refuses a stale form, a past start, an unknown feature and wrong money', async () => {
    const id = w.a.clinicId;
    const stale = await save(id, { based_on_version: 1 });
    expect([stale.status, stale.body.code]).toEqual([409, 'DEAL_CHANGED']);
    const before = await newest(id);
    for (const change of [
      { effective_on: istToday() },
      { features: { 'no-such-dock': { addon_price_paise: null, limits: {} } } },
      { amount_paise: 1499.5 },
      { amount_paise: -1 },
      { discount_paise: 700000 },
      { discount_ends_on: null },
      { features: { billing: { addon_price_paise: 0.5, limits: {} } } },
      { features: { billing: { addon_price_paise: null, limits: { invoices_issued: 1.5 } } } },
    ]) {
      expect([change, (await save(id, change)).status]).toEqual([change, 400]);
    }
    expect((await save(randomUUID(), { based_on_version: 0 })).status).toBe(404);
    expect(await newest(id)).toBe(before);
  });

  it('a clinic without a plan can get a deal', async () => {
    const id = randomUUID();
    await s.control`INSERT INTO clinics (id, name, slug, data_region)
      VALUES (${id}, 'Test Bare', ${`t094-${id}`}, 'ap-mumbai-1')`;
    const res = await save(id);
    expect(res.body.enabled_docks).toEqual(['ambient-scribe', 'reception-queue']);
  });
});

describe('safety', () => {
  it('no deal can name a safety check or the scribe gate', async () => {
    const id = w.a.clinicId;
    for (const change of [
      { scribe_live: true },
      { safety: { allergy: false } },
      { features: { 'safety.allergy': { addon_price_paise: null, limits: {} } } },
      { features: { allergy: { addon_price_paise: null, limits: {} } } },
      { features: { 'ambient-scribe': { addon_price_paise: null, limits: {}, gate: false } } },
    ]) {
      expect([change, (await save(id, change)).status]).toEqual([change, 400]);
    }
    // The database refuses the same, whoever writes.
    for (const features of [
      '{"safety.allergy": {"addon_price_paise": null, "limits": {}}}',
      '{"ambient-scribe": {"addon_price_paise": null, "limits": {}, "gate": false}}',
      '{"ambient-scribe": {"limits": {}}}',
      '{"ambient-scribe": {"addon_price_paise": null, "limits": {"consults": "off"}}}',
      '[]',
    ]) {
      const res = await s.control.begin(async (q) =>
        attempt(q, `UPDATE clinic_deals SET features = $1::text::jsonb WHERE clinic_id = $2`, [
          features,
          id,
        ]),
      );
      expect([features, res.code]).toEqual([features, '23514']);
    }
  });

  it('a deal with voice leaves the scribe gate shut', async () => {
    await save(w.a.clinicId);
    const [row] = await s.control`
      SELECT live FROM clinic_scribe_settings WHERE clinic_id = ${w.a.clinicId}`;
    expect(row?.live).toBe(false);
    await asRole(s.controlApp, { userId: w.superAdminId, clinicId: null }, async (q) => {
      const res = await attempt(
        q,
        `UPDATE clinic_scribe_settings SET live = true WHERE clinic_id = $1`,
        [w.a.clinicId],
      );
      expect(res.ok).toBe(false);
    });
  });
});

describe('who can read a deal', () => {
  it('the owner reads their own without notes; other staff and other clinics read nothing', async () => {
    const read = (userId: string | null, clinicId: string | null) =>
      asRole(s.controlApp, { userId, clinicId }, async (q) => ({
        clinics: (await q`SELECT DISTINCT clinic_id FROM clinic_deals`).map((r) => r.clinic_id),
        notes: (await q`SELECT deal_id FROM clinic_deal_notes`).length,
        features: (await q`SELECT * FROM app.clinic_deal_features(${w.a.clinicId})`).length,
      }));
    const nothing = { clinics: [], notes: 0, features: 0 };
    const { a, b } = w;
    expect(await read(a.ownerId, a.clinicId)).toEqual({
      ...nothing,
      clinics: [a.clinicId],
      features: 2,
    });
    expect(await read(a.doctorId, a.clinicId)).toEqual({ ...nothing, features: 2 });
    expect(await read(b.ownerId, b.clinicId)).toEqual({ ...nothing, clinics: [b.clinicId] });
    expect(await read(b.ownerId, a.clinicId)).toEqual(nothing);
    expect(await read(w.outsiderId, a.clinicId)).toEqual(nothing);
    expect(await read(null, null)).toEqual(nothing);
    expect((await read(w.superAdminId, null)).notes).toBeGreaterThan(0);
  });

  it('nobody in the app can change or delete a saved version', async () => {
    await asRole(s.controlApp, { userId: w.superAdminId, clinicId: null }, async (q) => {
      for (const text of [
        'UPDATE clinic_deals SET amount_paise = 1',
        'DELETE FROM clinic_deals',
        `UPDATE clinic_deal_notes SET notes = 'x'`,
        'DELETE FROM clinic_deal_notes',
      ]) {
        expect([text, (await attempt(q, text)).code]).toEqual([text, '42501']);
      }
    });
  });
});

describe('totals', () => {
  it('a deal’s price: amount and add-ons, less the discount until its last day', async () => {
    const deals = await withUser(controlDb, { userId: w.superAdminId }, (tx) =>
      currentDeals(tx, [w.a.clinicId]),
    );
    const deal = deals.get(w.a.clinicId);
    if (!deal) throw new Error('no deal');
    expect(dealPeriodPaise(deal, '2099-01-31')).toBe(600000 + 45000 - 30000);
    expect(dealPeriodPaise(deal, '2099-02-01')).toBe(645000);
    expect(dealMonthlyPaise(deal, '2099-02-01')).toBe(215000);
    expect(dealMonthlyPaise({ ...deal, billing_period: 'yearly' }, '2099-02-01')).toBe(53750);
  });

  it('the admin overview adds up the deals of active clinics', async () => {
    const total = async () => (await call('GET', '/api/admin/overview')).body.kpis.mrr_paise;
    const before = await total();
    await save(w.a.clinicId, { amount_paise: 900000 });
    expect(await total()).toBe(before + 100000);
    await call('PUT', `/api/admin/clinics/${w.a.clinicId}/subscription`, { status: 'past_due' });
    expect(await total()).toBeLessThan(before);
  });
});

function withoutStart({ effective_on: _on, ...terms }: typeof TERMS) {
  return terms;
}

describe('a paid add-on and payments (T-073)', () => {
  const ask = async (clinic: World['a'], dockId: string) => {
    const [row] = await s.control<{ id: string }[]>`
      INSERT INTO dock_requests (clinic_id, dock_id, requested_by)
      VALUES (${clinic.clinicId}, ${dockId}, ${clinic.ownerId}) RETURNING id`;
    return `/api/admin/requests/${row?.id}/resolve`;
  };
  const current = async (clinicId: string) =>
    (await call('GET', dealsPath(clinicId))).body.versions[0];

  it('approving writes the agreed price into the deal once, keeping the rest', async () => {
    expect((await save(w.b.clinicId)).status).toBe(201);
    const before = await current(w.b.clinicId);
    const path = await ask(w.b, 'billing');
    expect((await call('POST', path, { decision: 'approve_paid' })).status).toBe(400);
    const wrong = { decision: 'approve_paid', addon_price_paise: 9900, billing_period: 'monthly' };
    expect((await call('POST', path, wrong)).body.code).toBe('DEAL_CHANGED');

    const paid = { ...wrong, billing_period: 'quarterly' };
    expect((await call('POST', path, paid)).status).toBe(200);
    const after = await current(w.b.clinicId);
    expect(after.version).toBe(before.version + 1);
    expect(after.features.billing).toEqual({ addon_price_paise: 9900, limits: {} });
    expect(after.features['ambient-scribe']).toEqual(before.features['ambient-scribe']);
    expect([after.amount_paise, after.notes]).toEqual([before.amount_paise, before.notes]);
    expect((await call('POST', path, paid)).body.code).toBe('ALREADY_ANSWERED');
  });

  it('a change waiting to start is not overwritten, and the request stays open', async () => {
    expect((await save(w.b.clinicId, { effective_on: inDays(5) })).status).toBe(201);
    const path = await ask(w.b, 'tv-board');
    const body = { decision: 'approve_paid', addon_price_paise: 100, billing_period: 'quarterly' };
    expect((await call('POST', path, body)).body.code).toBe('DEAL_PLANNED');
    const [open] = await s.control`SELECT status FROM dock_requests
      WHERE clinic_id = ${w.b.clinicId} AND dock_id = 'tv-board'`;
    expect(open?.status).toBe('open');
  });

  it('an unpaid clinic shows in the overview until paid; a reversal brings it back', async () => {
    const terms = { discount_paise: 0, discount_ends_on: null, setup_fee_paise: 0 };
    const starts = { starts_on: inDays(-3), features: {} };
    expect((await save(w.a.clinicId, { ...terms, ...starts })).status).toBe(201);
    await s.control`UPDATE clinic_subscriptions SET status = 'active', ends_at = NULL
      WHERE clinic_id = ${w.a.clinicId}`;
    const due = async () =>
      (await call('GET', '/api/admin/overview')).body.dues.find(
        (d: { clinic_id: string }) => d.clinic_id === w.a.clinicId,
      );
    expect(await due()).toMatchObject({ overdue_paise: 600000, overdue_since: inDays(-3) });

    const base = `/api/admin/clinics/${w.a.clinicId}/payments`;
    const payment = {
      id: randomUUID(),
      amount_paise: 600000,
      paid_on: inDays(0),
      method: 'bank_transfer',
      reference: null,
      note: null,
    };
    expect((await call('POST', base, payment)).status).toBe(201);
    expect((await call('POST', base, payment)).body.code).toBe('DUPLICATE_KEY');
    expect(await due()).toBeUndefined();

    const reverse = `${base}/${payment.id}/reverse`;
    expect((await call('POST', reverse, { reason: 'Test wrong entry' })).status).toBe(201);
    expect((await call('POST', reverse, { reason: 'Again' })).body.code).toBe('ALREADY_REVERSED');
    expect(await due()).toMatchObject({ overdue_paise: 600000 });
    const list = (await call('GET', base)).body.payments;
    expect(list).toHaveLength(2);
  });
});

it('"Multiple doctors" and "Multiple clinics" can each have a price in a deal, which turns them on (T-186)', async () => {
  const ids = ['multi-doctor', 'multi-location'];
  const w = await buildWorld(s);
  const { clinicId } = w.a;
  const offered = (await call('GET', dealsPath(clinicId))).body;
  expect(JSON.stringify(offered)).toContain('Multiple doctors');
  expect(JSON.stringify(offered)).toContain('Multiple clinics');

  const features = Object.fromEntries(
    ids.map((id) => [id, { addon_price_paise: 50000, limits: {} }]),
  );
  expect((await save(clinicId, { features })).status).toBeLessThan(300);
  expect((await call('GET', dealsPath(clinicId))).body.versions[0].features).toMatchObject(
    Object.fromEntries(ids.map((id) => [id, { addon_price_paise: 50000 }])),
  );
  const on = (await access(w.a)).docks as unknown as { id: string; enabled: boolean }[];
  expect(on.filter((d) => ids.includes(d.id) && d.enabled)).toHaveLength(2);
});
