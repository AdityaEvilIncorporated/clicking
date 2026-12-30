import { randomUUID } from 'node:crypto';
import { BUILT_IN_FEATURE_IDS, UNBUILT_FEATURE_IDS } from '@clinic-os/schemas';
import { buildWorld, openStack, type World } from '@clinic-os/db/testing';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthRouteVariables } from '../auth-routes';
import { registerCatalogRoutes } from './catalog';
import { registerClinicDetailRoutes } from './clinic-detail';
import { registerClinicDocksRoutes } from './clinic-docks';
import { registerClinicSubscriptionRoutes } from './clinic-subscription';
import { registerClinicsRoutes } from './clinics';
import { registerRequestsRoutes } from './requests';
import type { AdminDeps, AdminRouter } from './shared';

/*
 * T-137: the admin only switches features that exist. Every route that takes a feature's id is
 * tried with a built-in one and an unbuilt one, and what was saved earlier keeps working.
 */

const s = openStack();
let w: World;
let app: Hono<{ Variables: AuthRouteVariables }>;
let planId: string;

const BUILT_IN = 'safety-checks';
const UNBUILT = 'mini-pharmacy';
const REFUSED = [
  [BUILT_IN, 'FEATURE_BUILT_IN'],
  [UNBUILT, 'FEATURE_NOT_BUILT'],
] as const;

const deps: AdminDeps = {
  emit: async () => undefined,
  getEncryptionKey: () => undefined,
  getEnv: () => ({}),
};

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
    c.set('dbs', { control: { db: s.orm('controlApp') } } as never);
    await next();
  });
  const router = app as AdminRouter;
  registerCatalogRoutes(router);
  registerClinicDetailRoutes(router);
  registerClinicDocksRoutes(router, deps);
  registerClinicSubscriptionRoutes(router, deps);
  registerClinicsRoutes(router);
  registerRequestsRoutes(router, deps);
  const [plan] = await s.control`
    INSERT INTO plans (key, name, monthly_price_paise)
    VALUES (${`old_${randomUUID().slice(0, 8)}`}, 'Saved before', 100) RETURNING id`;
  planId = plan?.id as string;
  for (const id of [BUILT_IN, UNBUILT, 'billing']) {
    await s.control`INSERT INTO plan_docks (plan_id, dock_id) VALUES (${planId}, ${id})`;
  }
});
afterAll(async () => {
  await s.end();
});

async function call(path: string, method = 'GET', body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

const clinicPath = () => `/api/admin/clinics/${w.a.clinicId}`;
const flip = (id: string, enabled: boolean | null) =>
  call(`${clinicPath()}/docks/${id}`, 'PUT', { enabled });

const deal = (version: number, features: Record<string, number | null>) => ({
  based_on_version: version,
  effective_on: null,
  template_plan_id: null,
  name: 'Test deal',
  billing_period: 'monthly',
  amount_paise: 100_000,
  gst: 'none',
  setup_fee_paise: 0,
  discount_paise: 0,
  discount_ends_on: null,
  features: Object.fromEntries(
    Object.entries(features).map(([id, price]) => [id, { addon_price_paise: price, limits: {} }]),
  ),
  trial_ends_on: null,
  starts_on: '2026-12-20',
  renews_on: null,
  notes: null,
});

const newestVersion = async () =>
  ((await call(`${clinicPath()}/deals`)).body.versions[0]?.version as number | undefined) ?? 0;

describe('only real switches (T-137)', () => {
  it('matches the catalogue: every listed feature is there, and the unbuilt ones say so', async () => {
    const rows = await s.control`SELECT id, tier FROM docks`;
    const tier = new Map(rows.map((r) => [r.id as string, r.tier as string]));
    for (const id of BUILT_IN_FEATURE_IDS) expect(tier.has(id)).toBe(true);
    for (const id of UNBUILT_FEATURE_IDS) expect(tier.get(id)).toBe('shell');
  });

  it.each(REFUSED)('%s: every route that would give it to a clinic says no', async (id, code) => {
    const refused = { status: 409, body: { code } };
    expect(await flip(id, true)).toMatchObject(refused);
    expect(
      await call(`/api/admin/plans/${planId}/docks/${id}`, 'PUT', { enabled: true }),
    ).toMatchObject(refused);
    expect(
      await call('/api/admin/plans', 'POST', {
        key: 'new_plan',
        name: 'New',
        monthly_price_paise: 0,
        dock_ids: [id],
      }),
    ).toMatchObject(refused);
    expect(
      await call('/api/admin/clinics', 'POST', {
        name: 'Test Clinic',
        owner_email: 'new-owner@example.test',
        starting_docks: [id],
      }),
    ).toMatchObject(refused);
    // The clinic's first deal may hold it from before, so take it out and then try to add it.
    const empty = deal(await newestVersion(), {});
    expect((await call(`${clinicPath()}/deals`, 'POST', empty)).status).toBe(201);
    const adding = deal(await newestVersion(), { [id]: null });
    expect(await call(`${clinicPath()}/deals`, 'POST', adding)).toMatchObject(refused);

    const [request] = await s.control`
      INSERT INTO dock_requests (clinic_id, dock_id, requested_by)
      VALUES (${w.a.clinicId}, ${id}, ${w.a.ownerId}) RETURNING id`;
    const resolve = (decision: string, extra = {}) =>
      call(`/api/admin/requests/${request?.id}/resolve`, 'POST', { decision, ...extra });
    expect(await resolve('approve_included')).toMatchObject(refused);
    expect(await resolve('grant_trial')).toMatchObject(refused);
    expect(
      await resolve('approve_paid', { addon_price_paise: 100, billing_period: 'monthly' }),
    ).toMatchObject(refused);
    expect((await resolve('decline')).status).toBe(200);
  });

  it('switches an unbuilt feature off, and never a built-in one', async () => {
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
      VALUES (${w.a.clinicId}, 'analytics', true, 'override')`;
    expect((await flip('analytics', false)).status).toBe(200);
    expect((await flip('analytics', null)).status).toBe(200);
    expect((await flip(BUILT_IN, false)).body.code).toBe('FEATURE_BUILT_IN');
    expect((await flip(BUILT_IN, null)).status).toBe(200);
  });

  it('leaves built-in ones out of every list, and still loads and saves old records', async () => {
    const catalog = (await call('/api/admin/catalog')).body;
    const detail = (await call(clinicPath())).body;
    const deals = (await call(`${clinicPath()}/deals`)).body;
    const template = deals.templates.find((t: { id: string }) => t.id === planId);
    for (const id of BUILT_IN_FEATURE_IDS) {
      expect(catalog.docks.map((d: { id: string }) => d.id)).not.toContain(id);
      expect(catalog.plan_docks.map((d: { dock_id: string }) => d.dock_id)).not.toContain(id);
      expect(detail.docks.map((d: { id: string }) => d.id)).not.toContain(id);
      expect(deals.features.map((d: { id: string }) => d.id)).not.toContain(id);
    }
    expect(Object.keys(template.features)).toEqual(['billing']);

    // The old plan can be renamed, copied and have a feature taken out.
    expect(
      (
        await call(`/api/admin/plans/${planId}`, 'PUT', {
          name: 'Saved again',
          monthly_price_paise: 200,
          active: true,
        })
      ).status,
    ).toBe(200);
    expect(
      (await call(`/api/admin/plans/${planId}/copy`, 'POST', { key: 'copy_x', name: 'Copy' }))
        .status,
    ).toBe(201);
    expect(
      (await call(`/api/admin/plans/${planId}/docks/${UNBUILT}`, 'PUT', { enabled: false })).status,
    ).toBe(200);

    // A deal that already had an unbuilt feature can be saved again, but not priced anew.
    const version = await newestVersion();
    await s.control`
      INSERT INTO clinic_deals (clinic_id, version, name, billing_period, amount_paise, gst,
                                features, starts_on)
      VALUES (${w.a.clinicId}, ${version + 1}, 'Saved before', 'monthly', 100, 'none',
              ${s.control.json({
                [UNBUILT]: { addon_price_paise: 500, limits: {} },
                [BUILT_IN]: { addon_price_paise: null, limits: {} },
              })}, '2026-12-20')`;
    expect((await call(clinicPath())).status).toBe(200);
    const again = await call(
      `${clinicPath()}/deals`,
      'POST',
      deal(version + 1, { [UNBUILT]: 500, [BUILT_IN]: null }),
    );
    expect(again.status).toBe(201);
    const dearer = await call(
      `${clinicPath()}/deals`,
      'POST',
      deal(version + 2, { [UNBUILT]: 900 }),
    );
    expect(dearer).toMatchObject({ status: 409, body: { code: 'FEATURE_NOT_BUILT' } });
  });
});
