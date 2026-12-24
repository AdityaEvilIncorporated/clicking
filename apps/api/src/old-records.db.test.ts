import { randomUUID } from 'node:crypto';
import { createClinicDbRouter, createDb } from '@clinic-os/db';
import {
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  refreshMirror,
  type ClinicWorld,
  type World,
} from '@clinic-os/db/testing';
import {
  createDbEntitlements,
  type DockEnv,
  type DockObjectStorage,
} from '@clinic-os/dock-sdk/server';
import type { Role } from '@clinic-os/schemas';
import { createDockApi } from '@clinic-os/station/server';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverDocks } from './docks.gen';
import { registerOwnerRoutes } from './owner-routes';

/*
 * T-123: vitals, lab results and bills made before a feature was switched off can still be read
 * through the API, by the same people as before, and nothing can be added. The database's own rules
 * are in each dock's isolation test.
 */

const DOCKS = ['vitals-panel', 'lab-lite', 'billing'];
const s = openStack();
const handle = createDb(CONTROL_APP_URL, { max: 2 });
const router = createClinicDbRouter({
  control: handle.db,
  defaultPatientDatabaseUrl: PATIENT_APP_URL,
  encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
});
let w: World;
let a: Records;
let b: Records;

interface Records {
  patient: string;
  order: string;
  file: string;
  bill: string;
}

const storage: DockObjectStorage = {
  kind: 'test',
  put: () => Promise.reject(new Error('nothing may be stored')),
  get: (key) =>
    Promise.resolve({ key, size: 4, contentType: 'application/pdf', body: new Uint8Array(4) }),
  head: () => Promise.resolve(null),
  delete: () => Promise.reject(new Error('nothing may be deleted')),
  list: () => Promise.resolve([]),
};

async function fill(c: ClinicWorld): Promise<Records> {
  const db = s.patient;
  const [order, item, file, bill] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await db`INSERT INTO dk_vitals_panel_entries (clinic_id, patient_id, bp_sys, bp_dia, recorded_by)
           VALUES (${c.clinicId}, ${c.patientId}, 121, 81, ${c.ownerId})`;
  await db`INSERT INTO dk_lab_lite_orders (id, clinic_id, patient_id, order_number, ordered_by)
           VALUES (${order}, ${c.clinicId}, ${c.patientId}, 1, ${c.ownerId})`;
  await db`INSERT INTO dk_lab_lite_order_items (id, clinic_id, order_id, test_name, sample_type)
           VALUES (${item}, ${c.clinicId}, ${order}, 'Sample test', 'Blood')`;
  await db`UPDATE dk_lab_lite_orders SET status = 'collected', collected_by = ${c.ownerId},
                  collected_at = now() WHERE id = ${order}`;
  await db`INSERT INTO dk_lab_lite_results (clinic_id, order_id, order_item_id, version, value, entered_by)
           VALUES (${c.clinicId}, ${order}, ${item}, 1, '11.5', ${c.ownerId})`;
  await db`INSERT INTO dk_lab_lite_results
             (id, clinic_id, order_id, version, file_key, file_type, file_size, entered_by)
           VALUES (${file}, ${c.clinicId}, ${order}, 1, 'clinics/x/lab/x.pdf', 'application/pdf', 4,
                   ${c.ownerId})`;
  await db`UPDATE dk_lab_lite_orders SET status = 'resulted', result_version = 1,
                  resulted_by = ${c.ownerId}, resulted_at = now() WHERE id = ${order}`;
  await db`INSERT INTO dk_billing_invoices (id, clinic_id, patient_id, invoice_number, invoice_date,
                  seq_number, subtotal_paise, total_paise, issued_by)
           VALUES (${bill}, ${c.clinicId}, ${c.patientId}, 'INV-OLD-1', '2026-12-01', 1, 50000, 50000,
                   ${c.ownerId})`;
  await db`INSERT INTO dk_billing_line_items (clinic_id, invoice_id, category, description,
                  unit_price_paise, taxable_paise, line_total_paise)
           VALUES (${c.clinicId}, ${bill}, 'consultation', 'Consultation', 50000, 50000, 50000)`;
  await db`INSERT INTO dk_billing_payments (clinic_id, invoice_id, method, amount_paise, received_by)
           VALUES (${c.clinicId}, ${bill}, 'cash', 20000, ${c.ownerId})`;
  return { patient: c.patientId, order, file, bill };
}

async function setDocks(c: ClinicWorld, enabled: boolean) {
  for (const dock of DOCKS) {
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
      VALUES (${c.clinicId}, ${dock}, ${enabled}, 'override')
      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = ${enabled}`;
  }
  await refreshMirror(s, c.clinicId);
}

function call(path: string, opts: { role?: Role; userId?: string; body?: object } = {}) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId: w.a.clinicId, userId: opts.userId ?? w.a.ownerId });
    c.set('role', opts.role ?? 'owner');
    await next();
  });
  app.route(
    '/',
    createDockApi({
      docks: serverDocks,
      entitlements: createDbEntitlements(s.orm('controlApp')),
      db: s.orm('patientApp'),
      storage,
    }),
  );
  return app.request(`/api/d${path}`, {
    ...(opts.body
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(opts.body),
        }
      : {}),
  });
}
const read = async (path: string, opts: { role?: Role; userId?: string } = {}) => {
  const res = await call(path, opts);
  return { status: res.status, body: (await res.json()) as Record<string, never> };
};

beforeAll(async () => {
  w = await buildWorld(s);
  a = await fill(w.a);
  b = await fill(w.b);
  await s.patient`
    INSERT INTO dock_settings (clinic_id, dock_id, key, value, updated_by)
    VALUES (${w.a.clinicId}, 'billing', 'upi_vpa', '"clinic@bank"'::jsonb, ${w.a.ownerId})`;
  await setDocks(w.a, false);
  await setDocks(w.b, true);
});
afterAll(async () => {
  await Promise.all([s.end(), router.close(), handle.sql.end()]);
});

describe('old records of switched-off features', () => {
  it('shows the patient’s old vitals', async () => {
    const res = await read(`/vitals-panel/patients/${a.patient}/entries`, { role: 'doctor' });
    expect(res.status).toBe(200);
    expect(res.body.entries).toMatchObject([{ bp_sys: 121, bp_dia: 81 }]);
  });

  it('shows old lab orders and results, and the results only to who could see them', async () => {
    const list = await read(`/lab-lite/patients/${a.patient}/orders`);
    expect(list.body.orders).toMatchObject([{ id: a.order, test_names: ['Sample test'] }]);
    const seen = await read(`/lab-lite/orders/${a.order}`, { role: 'doctor' });
    expect(seen.body.order).toMatchObject({
      results: [{ version: 1, values: [{ value: '11.5' }], file: { id: a.file } }],
    });
    const desk = await read(`/lab-lite/orders/${a.order}`, { role: 'receptionist' });
    expect(desk.body.order).toMatchObject({ result_version: 1, results: [] });

    const path = `/lab-lite/orders/${a.order}/files/${a.file}`;
    expect((await call(path, { role: 'doctor' })).headers.get('content-type')).toBe(
      'application/pdf',
    );
    expect((await call(path, { role: 'receptionist' })).status).toBe(403);
  });

  it('shows old bills, without a way to pay them', async () => {
    const list = await read(`/billing/patients/${a.patient}/invoices`, { role: 'receptionist' });
    expect(list.body.invoices).toMatchObject([
      { id: a.bill, status: 'part_paid', total_paise: 50000, due_paise: 30000 },
    ]);
    const bill = await read(`/billing/invoices/${a.bill}/receipt`);
    expect(bill.body.receipt).toMatchObject({
      upi_vpa: null,
      upi_uri: null,
      line_items: [{ description: 'Consultation' }],
      payments: [{ method: 'cash', amount_paise: 20000 }],
    });
    expect((await call(`/billing/patients/${a.patient}/invoices`, { role: 'nurse' })).status).toBe(
      403,
    );
  });

  it('takes nothing new', async () => {
    for (const [path, body] of [
      ['/vitals-panel/entries', { patient_id: a.patient, pulse: 70 }],
      ['/lab-lite/orders', { encounter_id: w.a.encounterId, test_ids: [], other_tests: ['x'] }],
      [`/lab-lite/orders/${a.order}/share`, {}],
      [`/billing/invoices/${a.bill}/payments`, { payments: [], expected_due_paise: 30000 }],
      [`/billing/invoices/${a.bill}/refund`, { amount_paise: 1, method: 'cash', reason: 'x' }],
    ] as const) {
      const res = await call(path, { body });
      expect([path, res.status]).toEqual([path, 403]);
      expect(await res.json()).toMatchObject({ error: 'dock_not_enabled' });
    }
  });

  it('shows nothing of another clinic, whose features are on', async () => {
    for (const path of [
      `/vitals-panel/patients/${b.patient}/entries`,
      `/lab-lite/orders/${b.order}`,
      `/lab-lite/orders/${b.order}/files/${b.file}`,
      `/billing/invoices/${b.bill}/receipt`,
    ]) {
      expect([path, (await read(path)).status]).toEqual([path, 404]);
    }
    expect((await read(`/lab-lite/patients/${b.patient}/orders`)).body.orders).toEqual([]);
    expect((await read(`/billing/patients/${b.patient}/invoices`)).body.invoices).toEqual([]);
  });

  it('leaves the bills out of the owner’s overview while Billing is off', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set(
        'session' as never,
        {
          user: { id: w.a.ownerId, email: 'o@example.test', full_name: 'Test Owner' },
          memberships: [],
          activeClinicId: w.a.clinicId,
          activeRole: 'owner',
        } as never,
      );
      c.set('clinic' as never, { userId: w.a.ownerId, clinicId: w.a.clinicId } as never);
      c.set('role' as never, 'owner' as never);
      c.set(
        'dbs' as never,
        {
          control: { db: handle.db },
          clinicDb: router,
        } as never,
      );
      await next();
    });
    registerOwnerRoutes(app as never);
    const total = async () => {
      const res = await app.request('/api/owner/overview');
      expect(res.status).toBe(200);
      return ((await res.json()) as { total_collections_paise: number }).total_collections_paise;
    };
    expect(await total()).toBe(0);
    await setDocks(w.a, true);
    expect(await total()).toBe(20000);
    await setDocks(w.a, false);
  });

  it('shows nothing to a person who was removed from the clinic', async () => {
    await s.control`UPDATE clinic_memberships SET active = false
                     WHERE clinic_id = ${w.a.clinicId} AND user_id = ${w.a.doctorId}`;
    await refreshMirror(s, w.a.clinicId);
    const as = { role: 'doctor' as const, userId: w.a.doctorId };
    expect((await read(`/vitals-panel/patients/${a.patient}/entries`, as)).status).toBe(404);
    expect((await read(`/lab-lite/orders/${a.order}`, as)).status).toBe(404);
    expect((await read(`/billing/patients/${a.patient}/invoices`, as)).body.invoices).toEqual([]);
  });
});
