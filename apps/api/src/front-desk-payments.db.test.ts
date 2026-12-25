import { randomUUID } from 'node:crypto';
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
import type { AuthenticatedContext } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import type { MiddlewareHandler } from 'hono';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './index';

/*
 * T-115 through the real API, with all three docks: a fee taken at the front desk is saved in the
 * one active money dock, and the owner's overview adds up what the docks' own days show.
 */

const s = openStack();
let w: World;
let a: ClinicWorld;

beforeEach(async () => {
  w = await buildWorld(s);
  a = w.a;
  await setDocks({ 'fee-tally': true, billing: false });
});
afterAll(async () => {
  await s.end();
});

async function setDocks(docks: Record<string, boolean>, clinic = a) {
  for (const [dock, enabled] of Object.entries({ 'reception-queue': true, ...docks })) {
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
      VALUES (${clinic.clinicId}, ${dock}, ${enabled}, 'override')
      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = ${enabled}`;
  }
  await refreshMirror(s, clinic.clinicId);
}

type Json = Record<string, unknown>;

function call(clinic = a) {
  const auth: MiddlewareHandler = async (c, next) => {
    const session: AuthenticatedContext = {
      user: {
        id: clinic.ownerId,
        email: 'owner@example.test',
        full_name: 'Test Owner',
        is_super_admin: false,
        two_factor_enabled: false,
      },
      memberships: [
        {
          clinic_id: clinic.clinicId,
          clinic_name: 'Test Clinic',
          clinic_slug: 'test-clinic',
          city: 'Testpur',
          role: 'owner',
        },
      ],
      activeClinicId: clinic.clinicId,
      activeRole: 'owner',
    };
    c.set('session', session);
    c.set('clinic', { userId: clinic.ownerId, clinicId: clinic.clinicId });
    c.set('role', 'owner');
    await next();
  };
  const app = createApp({
    databases: {
      controlUrl: CONTROL_APP_URL,
      defaultPatientUrl: PATIENT_APP_URL,
      encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    },
    auth,
    storage: createMemoryStorage(),
  });
  return async <T = Json>(path: string, body?: object, method = body ? 'POST' : 'GET') => {
    const res = await app.request(`/api/${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json()) as T };
  };
}

interface Visit extends Json {
  encounter_id: string;
  fee_status: string | null;
  payment_saved: boolean | null;
  payment_error: string | null;
}

const checkIn = (fee_status: string, extra: object = {}, clinic = a) =>
  call(clinic)<Visit>('d/reception-queue/check-in', {
    patient_id: clinic.patientId,
    fee_status,
    fee_amount_paise: 40_000,
    consent: { ambient_recording: false },
    ...extra,
  });
const setFee = (id: string, fee_status: string, clinic = a) =>
  call(clinic)<Visit>(`d/reception-queue/queue/${id}/fee`, { fee_status }, 'PATCH');
/** What the queue shows for a visit. */
async function shown(id: string): Promise<string | null | undefined> {
  const { body } = await call()<{ waiting: Visit[]; in_cabin: Visit[] }>('d/reception-queue/state');
  return [...body.waiting, ...body.in_cabin].find((v) => v.encounter_id === id)?.fee_status;
}
/** Everything saved for a visit, read past RLS. */
async function savedRows(id: string) {
  const tally = await s.patient`
    SELECT fee_status AS method, amount_paise, recorded_by AS by FROM dk_fee_tally_entries
     WHERE encounter_id = ${id} AND fee_status <> 'due'`;
  const billing = await s.patient`
    SELECT p.method, p.amount_paise, p.received_by AS by
      FROM dk_billing_payments p JOIN dk_billing_invoices i ON i.id = p.invoice_id
     WHERE i.encounter_id = ${id}`;
  return { tally: [...tally], billing: [...billing] };
}
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const closeDay = (dock: 'billing' | 'fee-tally') =>
  call()(`d/${dock}/day-close`, {
    date: today(),
    opening_cash_paise: 0,
    counted_cash_paise: 0,
    [dock === 'billing' ? 'seen_net_cash_paise' : 'seen_cash_paise']: 0,
  });

describe('a fee taken at check-in', () => {
  it('is saved once in Fee Tally when Billing is off', async () => {
    const res = await checkIn('cash');
    expect(res).toMatchObject({
      status: 201,
      body: { fee_status: 'cash', payment_saved: true, payment_error: null },
    });
    const row = { method: 'cash', amount_paise: 40_000, by: a.ownerId };
    expect(await savedRows(res.body.encounter_id)).toEqual({ tally: [row], billing: [] });
    expect(await shown(res.body.encounter_id)).toBe('cash');
  });

  it.each([true, false])(
    'becomes one paid bill when Billing is on (Fee Tally on: %s)',
    async (tally) => {
      await setDocks({ billing: true, 'fee-tally': tally });
      const res = await checkIn('upi');
      expect(res.body).toMatchObject({ fee_status: 'upi', payment_saved: true });
      const row = { method: 'upi', amount_paise: 40_000, by: a.ownerId };
      expect(await savedRows(res.body.encounter_id)).toEqual({ tally: [], billing: [row] });
      const [bill] = await s.patient`
      SELECT i.status, i.total_paise, li.category FROM dk_billing_invoices i
        JOIN dk_billing_line_items li ON li.invoice_id = i.id
       WHERE i.encounter_id = ${res.body.encounter_id}`;
      expect(bill).toEqual({ status: 'paid', total_paise: 40_000, category: 'consultation' });
      expect(await shown(res.body.encounter_id)).toBe('upi');
      const [used] = await s.control`
      SELECT used FROM usage_meters
       WHERE clinic_id = ${a.clinicId} AND dock_id = 'billing' AND meter_key = 'invoices_issued'`;
      expect(Number(used?.used)).toBe(1);
    },
  );

  it.each(['fee-tally', 'billing'] as const)(
    'keeps the check-in and shows it as due when %s refuses the payment',
    async (dock) => {
      await setDocks({ billing: dock === 'billing' });
      expect((await closeDay(dock)).status).toBe(201);
      const res = await checkIn('cash');
      expect(res).toMatchObject({
        status: 201,
        body: { fee_status: 'due', payment_saved: false, payment_error: 'day_closed' },
      });
      expect(await savedRows(res.body.encounter_id)).toEqual({ tally: [], billing: [] });
      expect(await shown(res.body.encounter_id)).toBe('due');
      expect((await setFee(res.body.encounter_id, 'upi')).body).toMatchObject({
        fee_status: 'due',
        payment_saved: false,
        payment_error: 'day_closed',
      });
    },
  );

  it('works as before with neither money dock on', async () => {
    await setDocks({ 'fee-tally': false });
    const res = await checkIn('cash');
    expect(res.body).toMatchObject({
      fee_status: 'cash',
      payment_saved: null,
      payment_error: null,
    });
    expect(await shown(res.body.encounter_id)).toBe('cash');
    expect(await savedRows(res.body.encounter_id)).toEqual({ tally: [], billing: [] });
    expect((await setFee(res.body.encounter_id, 'due')).body.fee_status).toBe('due');
  });

  it.each([false, true])(
    'makes one visit and one payment of a request sent twice at once (Billing on: %s)',
    async (billing) => {
      await setDocks({ billing });
      const request_id = randomUUID();
      const both = await Promise.all([
        checkIn('cash', { request_id }),
        checkIn('cash', { request_id }),
      ]);
      for (const res of both) {
        expect(res).toMatchObject({
          status: 201,
          body: { encounter_id: request_id, fee_status: 'cash', payment_saved: true },
        });
      }
      expect(both[0]?.body.token_number).toBe(both[1]?.body.token_number);
      const rows = await savedRows(request_id);
      expect([rows.tally.length, rows.billing.length]).toEqual(billing ? [0, 1] : [1, 0]);
    },
  );
});

describe('the fee of a visit that did not start at the front desk', () => {
  /** As a confirmed QR check-in leaves it: a visit in the queue, with no front desk row. */
  async function qrVisit(clinic = a): Promise<string> {
    const [row] = await s.patient<{ id: string }[]>`
      INSERT INTO encounters (clinic_id, patient_id, status, token_number)
      VALUES (${clinic.clinicId}, ${clinic.patientId}, 'waiting', 901)
      RETURNING id`;
    if (!row) throw new Error('no visit');
    return row.id;
  }
  const pay = (id: string, body: object, clinic = a) =>
    call(clinic)<Visit>(`d/reception-queue/queue/${id}/fee`, body, 'PATCH');
  const noteOf = async (id: string) => {
    const rows = await s.patient`
      SELECT fee_status, fee_amount_paise, checked_in_by FROM dk_reception_queue_checkins
       WHERE encounter_id = ${id}`;
    return [...rows];
  };

  it.each(['fee-tally', 'billing', 'neither'] as const)(
    'can be taken in the queue (money dock: %s)',
    async (dock) => {
      await setDocks({ billing: dock === 'billing', 'fee-tally': dock === 'fee-tally' });
      const id = await qrVisit();
      const res = await pay(id, { fee_status: 'cash', fee_amount_paise: 30_000 });
      expect(res).toMatchObject({
        status: 200,
        body: { fee_status: 'cash', payment_saved: dock === 'neither' ? null : true },
      });
      const row = { method: 'cash', amount_paise: 30_000, by: a.ownerId };
      expect(await savedRows(id)).toEqual({
        tally: dock === 'fee-tally' ? [row] : [],
        billing: dock === 'billing' ? [row] : [],
      });
      expect(await noteOf(id)).toEqual([
        { fee_status: 'cash', fee_amount_paise: 30_000, checked_in_by: a.ownerId },
      ]);
      expect(await shown(id)).toBe('cash');
    },
  );

  it('is one bill when it is paid later, in parts', async () => {
    await setDocks({ billing: true });
    const id = await qrVisit();
    const later = await pay(id, { fee_status: 'due', fee_amount_paise: 40_000 });
    expect(later.body).toMatchObject({ fee_status: 'due', fee_due_paise: 40_000 });
    const part = await pay(id, {
      fee_status: 'split',
      fee_split: { cash_paise: 10_000, upi_paise: 5_000 },
    });
    expect(part.body).toMatchObject({ payment_saved: true, fee_due_paise: 25_000 });
    // The same part sent again, from a screen that still shows the whole fee as due.
    const again = await pay(id, {
      fee_status: 'split',
      fee_split: { cash_paise: 10_000, upi_paise: 5_000 },
      owed_paise: 40_000,
    });
    expect(again).toMatchObject({ status: 409, body: { error: 'fee_changed' } });
    const rest = await pay(id, { fee_status: 'upi' });
    expect(rest.body).toMatchObject({ payment_saved: true, fee_due_paise: 0 });
    const bills = await s.patient`
      SELECT status, total_paise, paid_paise FROM dk_billing_invoices WHERE encounter_id = ${id}`;
    expect([...bills]).toEqual([{ status: 'paid', total_paise: 40_000, paid_paise: 40_000 }]);
  });

  it('goes to the bill that staff already made for the visit', async () => {
    await setDocks({ billing: true });
    const id = await qrVisit();
    const made = await call()('d/billing/invoices', {
      patient_id: a.patientId,
      encounter_id: id,
      line_items: [
        {
          category: 'consultation',
          description: 'Consultation',
          quantity: 1,
          unit_price_paise: 70_000,
        },
      ],
      payments: [],
    });
    expect(made.status).toBe(201);
    expect((await pay(id, { fee_status: 'cash', owed_paise: 70_000 })).body).toMatchObject({
      fee_status: 'cash',
      payment_saved: true,
    });
    const bills = await s.patient`
      SELECT status, paid_paise FROM dk_billing_invoices WHERE encounter_id = ${id}`;
    expect([...bills]).toEqual([{ status: 'paid', paid_paise: 70_000 }]);
  });

  it('is taken once when two people take it at the same time', async () => {
    await setDocks({ billing: true });
    const id = await qrVisit();
    const cash = { fee_status: 'cash', fee_amount_paise: 40_000 };
    await Promise.all([pay(id, cash), pay(id, cash)]);
    expect((await savedRows(id)).billing).toHaveLength(1);
    expect(await noteOf(id)).toHaveLength(1);
  });

  it('is refused for a cancelled visit, another clinic, and a split that does not add up', async () => {
    const id = await qrVisit();
    const cash = { fee_status: 'cash', fee_amount_paise: 40_000 };
    expect((await pay(id, cash, w.b)).status).toBe(404);
    const over = { cash_paise: 30_000, upi_paise: 20_000 };
    expect((await pay(id, { ...cash, fee_status: 'split', fee_split: over })).status).toBe(400);
    expect((await pay(id, { fee_status: 'split' })).status).toBe(400);
    await call()(`d/reception-queue/queue/${id}/cancel`, {});
    expect((await pay(id, cash)).status).toBe(404);
    expect(await savedRows(id)).toEqual({ tally: [], billing: [] });
    expect(await noteOf(id)).toEqual([]);
  });
});

describe('a fee paid part in cash and part by UPI at check-in (T-120)', () => {
  const split = (cash_paise: number, extra: object = {}) =>
    checkIn('split', { fee_split: { cash_paise, upi_paise: 40_000 - cash_paise }, ...extra });
  const parts = (cash: number) => [
    { method: 'cash', amount_paise: cash, by: a.ownerId },
    { method: 'upi', amount_paise: 40_000 - cash, by: a.ownerId },
  ];
  const sorted = async (id: string) =>
    (await savedRows(id)).billing.sort((x, y) => String(x.method).localeCompare(String(y.method)));

  it('is one paid bill with two payments, and shows as paid on the queue', async () => {
    await setDocks({ billing: true });
    const res = await split(25_000);
    expect(res).toMatchObject({
      status: 201,
      body: {
        fee_status: null,
        fee_amount_paise: 40_000,
        payment_saved: true,
        payment_error: null,
      },
    });
    const id = res.body.encounter_id;
    expect(await sorted(id)).toEqual(parts(25_000));
    const bills = await s.patient`
      SELECT status, total_paise, paid_paise FROM dk_billing_invoices WHERE encounter_id = ${id}`;
    expect([...bills]).toEqual([{ status: 'paid', total_paise: 40_000, paid_paise: 40_000 }]);
    expect(await shown(id)).toBeNull();
    const { body } = await call()('d/reception-queue/state');
    expect(body.takes_split).toBe(true);
  });

  it('saves nothing of it when it is refused', async () => {
    await setDocks({ billing: true });
    expect((await closeDay('billing')).status).toBe(201);
    const res = await split(25_000);
    expect(res).toMatchObject({
      status: 201,
      body: { fee_status: 'due', payment_saved: false, payment_error: 'day_closed' },
    });
    expect(await savedRows(res.body.encounter_id)).toEqual({ tally: [], billing: [] });
    const [bills] = await s.patient`
      SELECT count(*)::int AS n FROM dk_billing_invoices WHERE clinic_id = ${a.clinicId}`;
    expect(bills?.n).toBe(0);
  });

  it('undoes the first payment and the bill when the second one fails', async () => {
    await setDocks({ billing: true });
    await s.patient.unsafe(`
      CREATE FUNCTION public.test_refuse_upi() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'test'; END $$;
      CREATE TRIGGER test_refuse_upi BEFORE INSERT ON dk_billing_payments
        FOR EACH ROW WHEN (NEW.method = 'upi') EXECUTE FUNCTION public.test_refuse_upi()`);
    try {
      const res = await split(25_000);
      expect(res).toMatchObject({
        status: 201,
        body: { fee_status: 'due', payment_saved: false, payment_error: 'payment_failed' },
      });
      expect(await savedRows(res.body.encounter_id)).toEqual({ tally: [], billing: [] });
    } finally {
      await s.patient.unsafe(`
        DROP TRIGGER test_refuse_upi ON dk_billing_payments;
        DROP FUNCTION public.test_refuse_upi()`);
    }
  });

  it('is saved once when sent twice, and says so when the second one differs', async () => {
    await setDocks({ billing: true });
    const request_id = randomUUID();
    const both = await Promise.all([split(25_000, { request_id }), split(25_000, { request_id })]);
    for (const res of both) {
      expect(res).toMatchObject({
        status: 201,
        body: { encounter_id: request_id, payment_saved: true, payment_error: null },
      });
    }
    expect((await split(10_000, { request_id })).body).toMatchObject({
      fee_status: null,
      payment_saved: false,
      payment_error: 'already_paid',
    });
    expect(await sorted(request_id)).toEqual(parts(25_000));
  });

  it.each([true, false])(
    'is refused in words where only one method can be saved (Fee Tally on: %s)',
    async (tally) => {
      await setDocks({ 'fee-tally': tally });
      const res = await split(25_000);
      expect(res).toMatchObject({
        status: 201,
        body: { fee_status: 'due', payment_saved: false, payment_error: 'split_needs_billing' },
      });
      expect(await savedRows(res.body.encounter_id)).toEqual({ tally: [], billing: [] });
      expect(await shown(res.body.encounter_id)).toBe('due');
      const { body } = await call()('d/reception-queue/state');
      expect(body.takes_split).toBe(false);
    },
  );

  it('gives the same day, day close and collections as a split taken in Billing', async () => {
    const figures = async (clinic: ClinicWorld, take: () => Promise<{ status: number }>) => {
      await setDocks({ billing: true, 'fee-tally': false }, clinic);
      expect((await take()).status).toBe(201);
      const day = await call(clinic)<Json & { invoices: Json[] }>('d/billing/summary');
      const close = await call(clinic)<{ day_close: Json }>('d/billing/day-close', {
        date: today(),
        opening_cash_paise: 10_000,
        counted_cash_paise: 35_000,
        seen_net_cash_paise: 25_000,
      });
      expect(close.status).toBe(201);
      const owner = await call(clinic)('owner/overview');
      const { expected_cash_paise, cash_received_paise, difference_paise } = close.body.day_close;
      return {
        totals: day.body.totals,
        outstanding: day.body.outstanding_paise,
        bills: day.body.invoices.map((i) => [i.status, i.total_paise, i.paid_paise, i.due_paise]),
        close: { expected_cash_paise, cash_received_paise, difference_paise },
        collections: owner.body.total_collections_paise,
        byMethod: owner.body.collections_by_method_paise,
      };
    };
    const desk = await figures(a, () => split(25_000));
    const billing = await figures(w.b, () =>
      call(w.b)('d/billing/invoices', {
        patient_id: w.b.patientId,
        line_items: [
          { category: 'consultation', description: 'Consult', unit_price_paise: 40_000 },
        ],
        payments: [
          { method: 'cash', amount_paise: 25_000 },
          { method: 'upi', amount_paise: 15_000 },
        ],
      }),
    );
    expect(desk).toEqual(billing);
    expect(desk).toMatchObject({
      close: { expected_cash_paise: 35_000, difference_paise: 0 },
      collections: 40_000,
      byMethod: { cash: 25_000, upi: 15_000, card: 0, other: 0 },
    });
  });
});

describe('a fee paid later or in part (T-142)', () => {
  const bills = async (id: string) => [
    ...(await s.patient`
      SELECT status, total_paise, paid_paise FROM dk_billing_invoices WHERE encounter_id = ${id}`),
  ];
  const day = async () =>
    (
      await call()<{
        outstanding_paise: number;
        totals: { all: { net_paise: number } };
        unbilled_visits: { encounter_id: string }[];
      }>('d/billing/summary')
    ).body;
  /** Without the visit that every test clinic starts with. */
  const unbilled = async () =>
    (await day()).unbilled_visits.map((v) => v.encounter_id).filter((id) => id !== a.encounterId);
  const move = (id: string, action: 'cancel' | 'skip') =>
    call()(`d/reception-queue/queue/${id}/${action}`, {});
  const part = (cash_paise: number, upi_paise = 0) =>
    checkIn('split', { fee_split: { cash_paise, upi_paise } });

  it('is a due bill from the start, also when sent twice, until it is paid', async () => {
    await setDocks({ billing: true });
    const request_id = randomUUID();
    const both = await Promise.all([
      checkIn('due', { request_id }),
      checkIn('due', { request_id }),
    ]);
    for (const res of both) {
      expect(res).toMatchObject({
        status: 201,
        body: {
          fee_status: 'due',
          fee_due_paise: 40_000,
          payment_saved: null,
          payment_error: null,
        },
      });
    }
    expect(await bills(request_id)).toEqual([
      { status: 'due', total_paise: 40_000, paid_paise: 0 },
    ]);
    expect((await day()).outstanding_paise).toBe(40_000);
    expect(await shown(request_id)).toBe('due');

    expect((await setFee(request_id, 'cash')).body).toMatchObject({
      fee_status: 'cash',
      fee_due_paise: 0,
      payment_saved: true,
    });
    expect(await bills(request_id)).toEqual([
      { status: 'paid', total_paise: 40_000, paid_paise: 40_000 },
    ]);
    expect(await day()).toMatchObject({
      outstanding_paise: 0,
      totals: { all: { net_paise: 40_000 } },
    });
  });

  it.each([
    [15_000, 0],
    [10_000, 5_000],
  ])('keeps the rest due after a part of it (%s cash, %s UPI)', async (cash, upi) => {
    await setDocks({ billing: true });
    const res = await part(cash, upi);
    expect(res.body).toMatchObject({
      fee_status: 'due',
      fee_due_paise: 25_000,
      payment_saved: true,
      payment_error: null,
    });
    const id = res.body.encounter_id;
    expect(await bills(id)).toEqual([
      { status: 'part_paid', total_paise: 40_000, paid_paise: 15_000 },
    ]);
    expect(await day()).toMatchObject({
      outstanding_paise: 25_000,
      totals: { all: { net_paise: 15_000 } },
    });
    expect((await setFee(id, 'upi')).body).toMatchObject({ fee_due_paise: 0, payment_saved: true });
    expect(await bills(id)).toEqual([{ status: 'paid', total_paise: 40_000, paid_paise: 40_000 }]);
  });

  it.each(['cancel', 'skip'] as const)(
    'stops being asked for when the token is gone (%s), and money taken stays',
    async (action) => {
      await setDocks({ billing: true });
      const due = (await checkIn('due')).body.encounter_id;
      const partly = (await part(15_000)).body.encounter_id;
      for (const id of [due, partly]) expect((await move(id, action)).status).toBe(200);
      expect(await bills(due)).toEqual([
        { status: 'written_off', total_paise: 40_000, paid_paise: 0 },
      ]);
      expect(await bills(partly)).toEqual([
        { status: 'written_off', total_paise: 40_000, paid_paise: 15_000 },
      ]);
      expect(await day()).toMatchObject({
        outstanding_paise: 0,
        totals: { all: { net_paise: 15_000 } },
      });
      expect(await unbilled()).toEqual([]);
      const paid = (await checkIn('cash')).body.encounter_id;
      expect((await move(paid, action)).status).toBe(200);
      expect(await bills(paid)).toEqual([
        { status: 'paid', total_paise: 40_000, paid_paise: 40_000 },
      ]);
    },
  );

  it('says so when the day is closed, and lists the visit as one without a bill', async () => {
    await setDocks({ billing: true });
    expect((await closeDay('billing')).status).toBe(201);
    const res = await checkIn('due');
    expect(res).toMatchObject({
      status: 201,
      body: { fee_status: 'due', payment_error: 'day_closed' },
    });
    expect(await unbilled()).toEqual([res.body.encounter_id]);
  });

  it('changes nothing with Billing off, and invents no bill when it is switched on', async () => {
    const id = (await checkIn('due')).body.encounter_id;
    expect((await part(15_000)).body).toMatchObject({
      fee_status: 'due',
      payment_saved: false,
      payment_error: 'split_needs_billing',
    });
    await setDocks({ billing: true });
    expect(await day()).toMatchObject({ outstanding_paise: 0 });
    expect(await unbilled()).toContain(id);
    expect(await bills(id)).toEqual([]);
  });
});

describe('a fee changed on the waiting list', () => {
  it.each([false, true])(
    'is saved once when two people press at once (Billing on: %s)',
    async (billing) => {
      await setDocks({ billing });
      const { encounter_id: id } = (await checkIn('due')).body;
      const both = await Promise.all([setFee(id, 'cash'), setFee(id, 'cash')]);
      for (const res of both) expect(res.body).toMatchObject({ payment_saved: true });
      const rows = await savedRows(id);
      expect([...rows.tally, ...rows.billing]).toHaveLength(1);
    },
  );

  it('corrects a Fee Tally entry, and never shows a fee as paid once it is due there', async () => {
    const { encounter_id: id } = (await checkIn('cash')).body;
    expect((await setFee(id, 'upi')).body).toMatchObject({
      fee_status: 'upi',
      payment_saved: true,
    });
    expect((await savedRows(id)).tally).toMatchObject([{ method: 'upi', amount_paise: 40_000 }]);
    const due = { encounter_id: id, fee_status: 'due', amount_paise: 40_000 };
    expect((await call()('d/fee-tally/entries', due)).status).toBe(201);
    expect(await shown(id)).toBe('due');
  });

  it('leaves a paid bill alone, and a bill that staff already made', async () => {
    await setDocks({ billing: true });
    const { encounter_id: id } = (await checkIn('cash')).body;
    for (const next of ['upi', 'due']) {
      expect((await setFee(id, next)).body).toMatchObject({
        fee_status: 'cash',
        payment_error: 'already_paid',
      });
    }
    expect((await savedRows(id)).billing).toHaveLength(1);

    // From before Billing was on: the visit has no bill until staff make one.
    await setDocks({ billing: false });
    const open = (await checkIn('due')).body.encounter_id;
    await setDocks({ billing: true });
    const bill = () =>
      call()('d/billing/invoices', {
        patient_id: a.patientId,
        encounter_id: open,
        line_items: [
          { category: 'consultation', description: 'Consult', unit_price_paise: 70_000 },
        ],
      });
    expect((await bill()).status).toBe(201);
    expect(await bill()).toEqual({ status: 409, body: { error: 'visit_already_billed' } });
    expect((await setFee(open, 'cash')).body).toMatchObject({
      fee_status: 'due',
      payment_saved: false,
      payment_error: 'bill_open',
    });
    // From a screen that shows what is due on that bill, it is paid.
    const seen = { fee_status: 'cash', owed_paise: 70_000 };
    const paid = await call()<Visit>(`d/reception-queue/queue/${open}/fee`, seen, 'PATCH');
    expect(paid.body).toMatchObject({ fee_status: 'cash', payment_saved: true });
  });

  it('is not taken again in Billing for a visit already paid in Fee Tally', async () => {
    const { encounter_id: id } = (await checkIn('cash')).body;
    await setDocks({ billing: true });
    expect(await shown(id)).toBe('cash');
    expect((await setFee(id, 'upi')).body).toMatchObject({
      fee_status: 'cash',
      payment_saved: false,
      payment_error: 'visit_paid_in_fee_tally',
    });
    const rows = await savedRows(id);
    expect([rows.tally.length, rows.billing.length]).toEqual([1, 0]);
  });

  it('never reaches another clinic', async () => {
    await setDocks({ 'fee-tally': true }, w.b);
    const { encounter_id: id } = (await checkIn('due')).body;
    expect((await setFee(id, 'cash', w.b)).status).toBe(404);
    expect(await savedRows(id)).toEqual({ tally: [], billing: [] });
  });
});

it("vitals taken at check-in are in the patient's readings (T-142)", async () => {
  const vitals = { bp_systolic: 131, bp_diastolic: 84, pulse_bpm: 77 };
  expect((await checkIn('due', { vitals })).status).toBe(201);
  const { body } = await call()<{ entries: Json[]; latest: Json }>(
    `d/vitals-panel/patients/${a.patientId}/entries`,
  );
  expect(body.latest).toMatchObject({ bp_sys: 131, bp_dia: 84, pulse: 77 });
});

describe("the owner's collections", () => {
  it("equal the sum of both docks' own days, net of refunds, by method", async () => {
    const day = (n: number) =>
      new Date(Date.now() + 330 * 60_000 - n * 86_400_000).toISOString().slice(0, 10);
    // Fee Tally: UPI three days ago for a visit of today, and cash eight days ago (too old).
    for (const [n, method, paise] of [
      [3, 'upi', 50_000],
      [8, 'cash', 90_000],
    ] as const) {
      const id = (await checkIn('due')).body.encounter_id;
      await s.patient`
        INSERT INTO dk_fee_tally_entries (clinic_id, encounter_id, patient_id, fee_status, amount_paise,
                                          recorded_by, recorded_at)
        VALUES (${a.clinicId}, ${id}, ${a.patientId}, ${method}, ${paise}, ${a.ownerId},
                now() - make_interval(days => ${n}))`;
    }
    await checkIn('cash');
    await setDocks({ billing: true });
    const bill = await call()<{ invoice: { id: string } }>('d/billing/invoices', {
      patient_id: a.patientId,
      encounter_id: null,
      line_items: [{ description: 'Dressing', unit_price_paise: 100_000 }],
      payments: [
        { method: 'card', amount_paise: 70_000 },
        { method: 'upi', amount_paise: 30_000 },
      ],
    });
    // The UPI came in on the last day that counts; the refund goes out today, in cash.
    await s.patient`
      UPDATE dk_billing_payments SET received_at = now() - interval '6 days'
       WHERE invoice_id = ${bill.body.invoice.id} AND method = 'upi'`;
    const refund = { amount_paise: 10_000, method: 'cash', reason: 'Smaller dressing' };
    expect((await call()(`d/billing/invoices/${bill.body.invoice.id}/refund`, refund)).status).toBe(
      201,
    );
    // Cash paid out is not a refund to a patient, so it changes no collection.
    const paper = { id: randomUUID(), purpose: 'Printer paper', amount_paise: 5_000 };
    expect((await call()('d/billing/cash-outs', paper)).status).toBe(201);

    let sum = 0;
    for (let n = 0; n < 7; n += 1) {
      const tally = await call()<{ totals: { total_paise: number } }>(
        `d/fee-tally/summary?date=${day(n)}`,
      );
      const billing = await call()<{ totals: { all: { net_paise: number } } }>(
        `d/billing/summary?date=${day(n)}`,
      );
      sum += tally.body.totals.total_paise + billing.body.totals.all.net_paise;
    }
    const { body } = await call()('owner/overview');
    expect(body).toMatchObject({
      total_collections_paise: 180_000,
      collections_by_method_paise: { cash: 30_000, upi: 80_000, card: 70_000, other: 0 },
      upi_pct: 44,
      cash_pct: 17,
      fee_tally_available: true,
    });
    expect(sum).toBe(180_000);
    expect((await call(w.b)('owner/overview')).body.total_collections_paise).toBe(0);
  });
});
