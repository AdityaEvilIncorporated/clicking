import { withUser } from '@clinic-os/db/client';
import { createClinicDbRouter, createDb } from '@clinic-os/db';
import {
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { createDbEntitlements, type DockEnv } from '@clinic-os/dock-sdk/server';
import { isUnbuiltFeature } from '@clinic-os/schemas';
import type { AuthRouteVariables } from '../auth-routes';
import { createDockApi } from '@clinic-os/station/server';
import { sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverDocks } from '../docks.gen';
import { registerClinicDocksRoutes } from './clinic-docks';
import type { AdminDeps, AdminRouter } from './shared';

/*
 * T-056: a switch in the admin turns a feature off and on for one clinic, in the clinic's feature
 * list, its API and the patient database that the public pages read, with nobody from the clinic
 * signed in.
 */

const s = openStack();
const handle = createDb(CONTROL_APP_URL, { max: 2 });
const router = createClinicDbRouter({
  control: handle.db,
  defaultPatientDatabaseUrl: PATIENT_APP_URL,
  encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
});
/** A patient database that nothing listens on. */
const dead = createDb('postgres://nobody:nothing@127.0.0.1:1/none', { max: 1 });
let w: World;

const deps: AdminDeps = {
  emit: async () => undefined,
  getEncryptionKey: () => DEV_CLINIC_DB_ENCRYPTION_KEY,
  getEnv: () => ({}),
};

function admin(clinicDb: Pick<typeof router, 'getClinicDb'> = router) {
  const app = new Hono<{ Variables: AuthRouteVariables }>();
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
    c.set('dbs', { control: { db: handle.db }, clinicDb } as never);
    await next();
  });
  registerClinicDocksRoutes(app as AdminRouter, deps);
  return app;
}

const flip = (dockId: string, enabled: boolean, app = admin()) =>
  app.request(`/api/admin/clinics/${w.a.clinicId}/docks/${dockId}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });

/** The clinic's own API, as its owner. */
function clinic() {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', { userId: w.a.ownerId, clinicId: w.a.clinicId });
    await next();
  });
  app.route(
    '/',
    createDockApi({
      docks: serverDocks,
      entitlements: createDbEntitlements(handle.db),
      clinicDb: router,
    }),
  );
  return app;
}

const listed = async () =>
  ((await (await clinic().request('/api/docks')).json()) as { enabled: string[] }).enabled;

/** What the clinic's patient database believes, which is all the public pages can see. */
const inPatientDb = async (dockId: string) =>
  (
    await s.patient`SELECT 1 FROM clinic_docks_cache
                     WHERE clinic_id = ${w.a.clinicId} AND dock_id = ${dockId}`
  ).length > 0;

beforeAll(async () => {
  w = await buildWorld(s);
});
afterAll(async () => {
  await Promise.all([s.end(), router.close(), handle.sql.end(), dead.sql.end({ timeout: 1 })]);
});

describe('feature switches (T-056)', () => {
  const withApi = serverDocks.filter((d) => d.api).map((d) => d.manifest.id);
  const built = withApi.filter((id) => !isUnbuiltFeature(id));
  const unbuilt = withApi.filter(isUnbuiltFeature);

  it.each(built)('%s: off and on again, in the list, the API and the patient DB', async (id) => {
    for (const on of [true, false, true]) {
      expect((await flip(id, on)).status).toBe(200);
      // Before any request from the clinic, which would refresh the mirror by itself.
      expect(await inPatientDb(id)).toBe(on);
      expect((await listed()).includes(id)).toBe(on);
      const res = await clinic().request(`/api/d/${id}/nothing-here`);
      expect(res.status).toBe(on ? 404 : 403);
    }
  });

  // The admin refuses these (T-116), so the framework is switched on in the database itself.
  it.each(unbuilt)('%s: refused by the admin, still gated by the framework', async (id) => {
    expect((await flip(id, true)).status).toBe(409);
    expect((await listed()).includes(id)).toBe(false);
    const ask = () => clinic().request(`/api/d/${id}/nothing-here`);
    expect((await ask()).status).toBe(403);
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
      VALUES (${w.a.clinicId}, ${id}, true, 'override')
      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
    expect((await listed()).includes(id)).toBe(true);
    expect((await ask()).status).toBe(404);
  });

  it('saves nothing and says why when the clinic database cannot be reached', async () => {
    expect((await flip('qr-checkin', true)).status).toBe(200);
    const res = await flip('qr-checkin', false, admin({ getClinicDb: async () => dead.db }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      code: 'CLINIC_DB_UNREACHABLE',
      error: expect.stringContaining('nothing was changed'),
    });
    const rows = await s.control`SELECT enabled FROM clinic_dock_overrides
                                  WHERE clinic_id = ${w.a.clinicId} AND dock_id = 'qr-checkin'`;
    expect(rows[0]?.enabled).toBe(true);
    expect(await inPatientDb('qr-checkin')).toBe(true);
  });

  it('gives the snapshot to a Super Admin only', async () => {
    const read = (userId: string) =>
      withUser(handle.db, { userId }, (tx) =>
        tx.execute<{ s: unknown }>(
          sql`SELECT app.admin_mirror_snapshot(${w.a.clinicId}::uuid) AS s`,
        ),
      );
    expect((await read(w.superAdminId))[0]?.s).not.toBeNull();
    expect((await read(w.a.ownerId))[0]?.s).toBeNull();
  });
});
