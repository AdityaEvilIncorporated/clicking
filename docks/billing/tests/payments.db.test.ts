import { randomUUID } from 'node:crypto';
import {
  asRole,
  attempt,
  buildWorld,
  openStack,
  refreshMirror,
  type ClinicWorld,
  type World,
} from '@clinic-os/db/testing';
import { createDbEntitlements, createDockRouter, type DockEnv } from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { api } from '../api';
import type { DayTotals } from '../api/schemas';
import { todayIstDate } from '../api/schemas';

/* T-097: split and part payments, refunds by day and method, and the cash day close. */

const s = openStack();
/** A second set of connections: two people at two computers. */
const s2 = openStack();
const today = todayIstDate();
const daysAgo = (n: number) => todayIstDate(new Date(Date.now() - n * 86_400_000));
let w: World;
let a: ClinicWorld;

beforeEach(async () => {
  w = await buildWorld(s);
  a = w.a;
  await setDock(a.clinicId, 'billing', true);
});

afterAll(async () => {
  await s.end();
  await s2.end();
});

async function setDock(clinicId: string, dock: string, enabled: boolean) {
  await s.control`
    INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
    VALUES (${clinicId}, ${dock}, ${enabled}, 'override')
    ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = ${enabled}`;
  await refreshMirror(s, clinicId);
}

function caller(role: 'owner' | 'receptionist' = 'owner', userId = a.ownerId, stack = s) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId: a.clinicId, userId });
    c.set('role', role);
    c.set('db', stack.orm('patientApp'));
    await next();
  });
  app.route('/api/d/billing', createDockRouter(api, createDbEntitlements(stack.orm('controlApp'))));
  return async <T = Record<string, unknown>>(path: string, body?: object) => {
    const res = await app.request(`/api/d/billing${path}`, {
      ...(body
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    });
    return { status: res.status, body: (await res.json()) as T };
  };
}

interface Bill {
  id: string;
  status: string;
  paid_paise: number;
  due_paise: number;
}
interface Summary {
  totals: DayTotals;
  outstanding_paise: number;
  invoices: (Bill & { payments: { method: string; received_by: string }[] })[];
  day_payments: { invoice_id: string }[];
  day_close: { difference_paise: number } | null;
}

async function makeBill(paise: number, extra: object = {}): Promise<Bill> {
  const res = await caller()<{ invoice: Bill }>('/invoices', {
    patient_id: a.patientId,
    line_items: [{ category: 'consultation', description: 'Consult', unit_price_paise: paise }],
    ...extra,
  });
  expect(res.status).toBe(201);
  return res.body.invoice;
}
const summary = async (date = today) => (await caller()<Summary>(`/summary?date=${date}`)).body;

/** A paid bill whose payment came in `n` days ago, written as the migration owner. */
async function paidDaysAgo(n: number, method: string, paise: number): Promise<string> {
  const id = randomUUID();
  await s.patient`
    INSERT INTO dk_billing_invoices (id, clinic_id, patient_id, invoice_number, invoice_date, seq_number,
                                     subtotal_paise, total_paise, issued_by)
    VALUES (${id}, ${a.clinicId}, ${a.patientId}, ${`OLD-${id.slice(0, 8)}`}, ${daysAgo(n)}, 1,
            ${paise}, ${paise}, ${a.ownerId})`;
  await s.patient`
    INSERT INTO dk_billing_payments (clinic_id, invoice_id, method, amount_paise, received_by, received_at)
    VALUES (${a.clinicId}, ${id}, ${method}, ${paise}, ${a.ownerId}, now() - make_interval(days => ${n}))`;
  return id;
}

describe('receipts', () => {
  it("show the clinic's own name, also after it is changed", async () => {
    const bill = await makeBill(50_000);
    const names = async () => [
      (await caller()<{ receipt: { clinic_name: string } }>(`/invoices/${bill.id}/receipt`)).body
        .receipt.clinic_name,
      (await caller()<{ clinic_name: string }>('/summary')).body.clinic_name,
    ];
    expect(await names()).toEqual(['Test Clinic A', 'Test Clinic A']);
    await s.control`UPDATE clinics SET name = 'Test Renamed Clinic' WHERE id = ${a.clinicId}`;
    expect(await names()).toEqual(['Test Renamed Clinic', 'Test Renamed Clinic']);
  });
});

describe('payments', () => {
  it('splits one bill between cash and UPI, and records the bill amount, not the cash handed over', async () => {
    const bill = await makeBill(50_000);
    expect(bill).toMatchObject({ status: 'due', due_paise: 50_000 });

    const res = await caller('receptionist', a.doctorId)<{ invoice: Bill }>(
      `/invoices/${bill.id}/payments`,
      {
        expected_due_paise: 50_000,
        payments: [
          { method: 'cash', amount_paise: 30_000, cash_tendered_paise: 50_000 },
          { method: 'upi', amount_paise: 20_000, reference: 'UTR-1' },
        ],
      },
    );
    expect(res.status).toBe(201);
    expect(res.body.invoice).toMatchObject({ status: 'paid', paid_paise: 50_000, due_paise: 0 });

    const sum = await summary();
    expect(sum.totals.cash.received_paise).toBe(30_000);
    expect(sum.totals.upi.received_paise).toBe(20_000);
    expect(sum.totals.all.net_paise).toBe(50_000);
    expect(sum.invoices[0]?.payments.map((p) => [p.method, p.received_by])).toEqual([
      ['cash', a.doctorId],
      ['upi', a.doctorId],
    ]);

    const events = await s.patient`
      SELECT payload FROM event_outbox
       WHERE clinic_id = ${a.clinicId} AND type = 'invoice.paid' ORDER BY occurred_at`;
    expect(events.map((e) => [e.payload.method, e.payload.amount_paise])).toEqual([
      ['cash', 30_000],
      ['upi', 20_000],
    ]);
  });

  it('takes a part payment, then the rest, and never more than the bill', async () => {
    const bill = await makeBill(50_000, { payments: [{ method: 'cash', amount_paise: 10_000 }] });
    expect(bill).toMatchObject({ status: 'part_paid', due_paise: 40_000 });
    expect((await summary()).outstanding_paise).toBe(40_000);

    const over = await caller()(`/invoices/${bill.id}/payments`, {
      expected_due_paise: 40_000,
      payments: [
        { method: 'cash', amount_paise: 40_000 },
        { method: 'upi', amount_paise: 1 },
      ],
    });
    expect(over).toEqual({ status: 409, body: { error: 'payment_exceeds_due' } });
    // The first of the two went back as well.
    expect((await summary()).totals.all.received_paise).toBe(10_000);

    const rest = await caller()<{ invoice: Bill }>(`/invoices/${bill.id}/payments`, {
      expected_due_paise: 40_000,
      payments: [{ method: 'upi', amount_paise: 40_000 }],
    });
    expect(rest.body.invoice.status).toBe('paid');

    const tooMuch = await caller()('/invoices', {
      patient_id: a.patientId,
      encounter_id: null,
      line_items: [{ description: 'Consult', unit_price_paise: 100 }],
      payments: [{ method: 'cash', amount_paise: 101 }],
    });
    expect(tooMuch).toEqual({ status: 409, body: { error: 'payment_exceeds_due' } });
  });

  it('keeps the rules in the database, whatever writes to it', async () => {
    const bill = await makeBill(50_000);
    const res = await asRole(
      s.patientApp,
      { userId: a.ownerId, clinicId: a.clinicId },
      async (q) => {
        const pay = `INSERT INTO dk_billing_payments (clinic_id, invoice_id, method, amount_paise, received_by)
                   VALUES ($1, $2, 'cash', $3, $4)`;
        return {
          over: await attempt(q, pay, [a.clinicId, bill.id, 50_001, a.ownerId]),
          first: await attempt(q, pay, [a.clinicId, bill.id, 20_000, a.ownerId]),
          forged: await attempt(
            q,
            `UPDATE dk_billing_invoices SET status = 'paid', paid_paise = total_paise WHERE id = $1`,
            [bill.id],
          ),
          delBill: await attempt(q, `DELETE FROM dk_billing_invoices WHERE id = $1`, [bill.id]),
          row: (
            await q`SELECT status, paid_paise FROM dk_billing_invoices WHERE id = ${bill.id}`
          )[0],
        };
      },
    );
    expect(res.over).toMatchObject({ code: '23514', message: 'payments exceed the bill' });
    expect(res.first.ok).toBe(true);
    expect(res.forged.ok).toBe(true);
    expect(res.delBill.code).toBe('23503');
    expect(res.row).toEqual({ status: 'part_paid', paid_paise: 20_000 });
  });

  it('lets only one of two people settle the same bill at once', async () => {
    const bill = await makeBill(50_000);
    const pay = (stack: typeof s, method: string) =>
      caller(
        'receptionist',
        a.ownerId,
        stack,
      )<{ error?: string }>(`/invoices/${bill.id}/payments`, {
        expected_due_paise: 50_000,
        payments: [{ method, amount_paise: 50_000 }],
      });
    const both = await Promise.all([pay(s, 'cash'), pay(s2, 'upi')]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.status === 409)?.body.error).toBe('already_settled');
    expect((await summary()).totals.all.received_paise).toBe(50_000);
  });

  it('records two part payments pressed at once only once', async () => {
    const bill = await makeBill(50_000);
    const pay = (stack: typeof s) =>
      caller(
        'receptionist',
        a.ownerId,
        stack,
      )(`/invoices/${bill.id}/payments`, {
        expected_due_paise: 50_000,
        payments: [{ method: 'cash', amount_paise: 20_000 }],
      });
    const both = await Promise.all([pay(s), pay(s2)]);
    expect(both.find((r) => r.status === 409)?.body).toEqual({
      error: 'due_changed',
      due_paise: 30_000,
    });
    expect((await summary()).totals.cash.received_paise).toBe(20_000);
  });

  it('refuses a third payment racing in directly, past the API', async () => {
    const bill = await makeBill(50_000);
    const pay = (stack: typeof s) =>
      asRole(stack.patientApp, { userId: a.ownerId, clinicId: a.clinicId }, (q) =>
        attempt(
          q,
          `INSERT INTO dk_billing_payments (clinic_id, invoice_id, method, amount_paise, received_by)
           VALUES ($1, $2, 'cash', 30000, $3)`,
          [a.clinicId, bill.id, a.ownerId],
        ),
      );
    const both = await Promise.all([pay(s), pay(s2)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.find((r) => !r.ok)?.code).toBe('23514');
  });
});

describe('refunds across days and methods', () => {
  it('counts a payment on its day and a refund on the day and method it was paid out', async () => {
    const id = await paidDaysAgo(2, 'upi', 50_000);
    const res = await caller()<{ invoice: Bill }>(`/invoices/${id}/refund`, {
      amount_paise: 20_000,
      method: 'cash',
      reason: 'Test not done',
    });
    expect(res.body.invoice.status).toBe('partially_refunded');

    const then = await summary(daysAgo(2));
    expect(then.totals.upi).toEqual({
      received_paise: 50_000,
      refunded_paise: 0,
      net_paise: 50_000,
    });
    expect(then.totals.all.refunded_paise).toBe(0);

    const now = await summary();
    expect(now.invoices).toEqual([]);
    expect(now.totals.cash).toEqual({
      received_paise: 0,
      refunded_paise: 20_000,
      net_paise: -20_000,
    });
    expect(now.totals.upi.refunded_paise).toBe(0);
  });

  it('counts money taken today for an old bill today', async () => {
    const id = await paidDaysAgo(1, 'cash', 10_000);
    await s.patient`UPDATE dk_billing_invoices SET subtotal_paise = 15000, total_paise = 15000 WHERE id = ${id}`;
    const res = await caller()(`/invoices/${id}/payments`, {
      expected_due_paise: 5_000,
      payments: [{ method: 'cash', amount_paise: 5_000 }],
    });
    expect(res.status).toBe(201);
    expect((await summary(daysAgo(1))).totals.cash.received_paise).toBe(10_000);
    const now = await summary();
    expect(now.totals.cash.received_paise).toBe(5_000);
    expect(now.day_payments.map((p) => p.invoice_id)).toEqual([id]);
  });

  it('takes no more money on a fully refunded bill', async () => {
    const bill = await makeBill(50_000, { payments: [{ method: 'cash', amount_paise: 20_000 }] });
    const refund = await caller()<{ invoice: Bill }>(`/invoices/${bill.id}/refund`, {
      amount_paise: 20_000,
      method: 'cash',
      reason: 'Left without seeing the doctor',
    });
    expect(refund.body.invoice).toMatchObject({ status: 'refunded', due_paise: 0 });
    expect((await summary()).outstanding_paise).toBe(0);
    const again = await caller()(`/invoices/${bill.id}/payments`, {
      expected_due_paise: 30_000,
      payments: [{ method: 'cash', amount_paise: 30_000 }],
    });
    expect(again).toEqual({ status: 409, body: { error: 'already_settled' } });
  });
});

describe('day close', () => {
  const close = (over: object = {}) => ({
    date: today,
    opening_cash_paise: 100_000,
    counted_cash_paise: 125_000,
    seen_net_cash_paise: 25_000,
    ...over,
  });

  it('works out expected cash, asks for a note when it differs, locks the day, and only an owner reopens it', async () => {
    const bill = await makeBill(50_000, {
      payments: [
        { method: 'cash', amount_paise: 30_000 },
        { method: 'upi', amount_paise: 10_000 },
      ],
    });
    await caller()(`/invoices/${bill.id}/refund`, {
      amount_paise: 5_000,
      method: 'cash',
      reason: 'Overcharged',
    });

    const desk = caller('receptionist', a.doctorId);
    expect((await desk('/day-close', close({ seen_net_cash_paise: 30_000 }))).body.error).toBe(
      'day_changed',
    );
    expect(await desk('/day-close', close({ counted_cash_paise: 120_000 }))).toEqual({
      status: 400,
      body: { error: 'note_required', difference_paise: -5_000 },
    });
    expect((await desk('/day-close', close({ date: daysAgo(-1) }))).status).toBe(400);

    const done = await desk<{ day_close: Record<string, unknown> }>(
      '/day-close',
      close({ counted_cash_paise: 120_000, note: 'Gave ₹50 extra change' }),
    );
    expect(done.status).toBe(201);
    expect(done.body.day_close).toMatchObject({
      opening_cash_paise: 100_000,
      cash_received_paise: 30_000,
      cash_refunded_paise: 5_000,
      expected_cash_paise: 125_000,
      counted_cash_paise: 120_000,
      difference_paise: -5_000,
    });
    expect((await summary()).day_close?.difference_paise).toBe(-5_000);

    // Locked: no payment, refund, new bill or second close.
    const pay = {
      expected_due_paise: 10_000,
      payments: [{ method: 'cash', amount_paise: 10_000 }],
    };
    const refund = { amount_paise: 100, method: 'cash', reason: 'Late' };
    const newBill = {
      patient_id: a.patientId,
      line_items: [{ description: 'Late', unit_price_paise: 100 }],
    };
    for (const [path, body] of [
      [`/invoices/${bill.id}/payments`, pay],
      [`/invoices/${bill.id}/refund`, refund],
      ['/invoices', newBill],
      ['/day-close', close()],
    ] as const) {
      expect(await desk(path, body)).toEqual({ status: 409, body: { error: 'day_closed' } });
    }

    const reopen = { date: today, reason: 'Patient came back to pay' };
    expect((await desk('/day-close/reopen', reopen)).status).toBe(403);
    // Past the API as well: a member who is not the owner is refused by the database.
    const direct = await asRole(s.patientApp, { userId: a.doctorId, clinicId: a.clinicId }, (q) =>
      attempt(
        q,
        `UPDATE dk_billing_day_closes SET reopened_at = now(), reopened_by = $1, reopen_reason = 'x'`,
        [a.doctorId],
      ),
    );
    expect(direct.code).toBe('42501');

    expect((await caller()('/day-close/reopen', reopen)).status).toBe(200);
    expect((await caller()('/day-close/reopen', reopen)).body.error).toBe('day_not_closed');
    const audit = await s.patient`
      SELECT action, actor_user_id FROM audit_logs
       WHERE clinic_id = ${a.clinicId} AND action LIKE 'billing.day_%' ORDER BY occurred_at`;
    expect(audit.map((r) => [r.action, r.actor_user_id])).toEqual([
      ['billing.day_closed', a.doctorId],
      ['billing.day_reopened', a.ownerId],
    ]);

    // Open again, and both closes stay on record.
    expect((await desk(`/invoices/${bill.id}/payments`, pay)).status).toBe(201);
    expect(
      (
        await desk(
          '/day-close',
          close({ counted_cash_paise: 135_000, seen_net_cash_paise: 35_000 }),
        )
      ).status,
    ).toBe(201);
    const [n] = await s.patient`
      SELECT count(*)::int AS n FROM dk_billing_day_closes WHERE clinic_id = ${a.clinicId}`;
    expect(n?.n).toBe(2);
  });

  it('never misses a payment that is still being saved', async () => {
    const bill = await makeBill(10_000);
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let started = () => {};
    const inserted = new Promise<void>((r) => (started = r));
    const slow = asRole(s2.patientApp, { userId: a.ownerId, clinicId: a.clinicId }, async (q) => {
      await q`INSERT INTO dk_billing_payments (clinic_id, invoice_id, method, amount_paise, received_by)
              VALUES (${a.clinicId}, ${bill.id}, 'cash', 10000, ${a.ownerId})`;
      started();
      await held;
    });
    await inserted;
    const closing = caller()(
      '/day-close',
      close({ opening_cash_paise: 0, counted_cash_paise: 0, seen_net_cash_paise: 0 }),
    );
    await new Promise((r) => setTimeout(r, 200));
    release();
    await slow;
    expect(await closing).toEqual({ status: 409, body: { error: 'day_changed' } });
  });
});

describe('one payment, one place', () => {
  it('refuses a bill payment for a visit already paid in the fee tally', async () => {
    const tallyId = randomUUID();
    await s.patient`
      INSERT INTO event_outbox (clinic_id, type, idempotency_key, payload)
      VALUES (${a.clinicId}, 'invoice.paid', ${`fee-tally:${tallyId}:cash:50000`},
              ${s.patient.json({
                invoice_id: tallyId,
                patient_id: a.patientId,
                encounter_id: a.encounterId,
                amount_paise: 50_000,
                currency: 'INR',
                method: 'cash',
              })})`;
    const bill = {
      patient_id: a.patientId,
      line_items: [{ description: 'Consult', unit_price_paise: 50_000 }],
      payments: [{ method: 'cash', amount_paise: 50_000 }],
    };
    const refused = { status: 409, body: { error: 'visit_paid_in_fee_tally' } };
    expect(await caller()('/invoices', { ...bill, encounter_id: a.encounterId })).toEqual(refused);
    // The screen sends no visit: the patient's visit of the day is found, paid or left due.
    expect(await caller()('/invoices', bill)).toEqual(refused);
    expect(await caller()('/invoices', { ...bill, payments: [] })).toEqual(refused);
    expect((await summary()).totals.all.received_paise).toBe(0);
    // Staff say it is for something else.
    expect((await caller()('/invoices', { ...bill, encounter_id: null })).status).toBe(201);
  });
});

describe('writing off what is due (T-142)', () => {
  const writeOff = (id: string, due: number, role: 'owner' | 'receptionist' = 'owner') =>
    caller(role)(`/invoices/${id}/write-off`, {
      reason: 'Test patient can not pay',
      expected_due_paise: due,
    });

  it('is for an owner, once, for the amount they saw, and leaves the money taken alone', async () => {
    const bill = await makeBill(50_000, { payments: [{ method: 'cash', amount_paise: 10_000 }] });
    expect((await writeOff(bill.id, 40_000, 'receptionist')).status).toBe(403);
    expect((await writeOff(bill.id, 50_000)).body).toMatchObject({ error: 'due_changed' });
    expect(await writeOff(bill.id, 40_000)).toMatchObject({
      status: 201,
      body: { invoice: { status: 'written_off', due_paise: 0 } },
    });
    expect(await writeOff(bill.id, 40_000)).toEqual({
      status: 409,
      body: { error: 'already_settled' },
    });

    const day = await summary();
    expect(day.outstanding_paise).toBe(0);
    expect(day.totals.all.net_paise).toBe(10_000);
    const [log] = await s.patient`
      SELECT count(*)::int AS n FROM audit_logs
       WHERE entity_id = ${bill.id} AND action = 'invoice.written_off'`;
    expect(log?.n).toBe(1);

    const pay = { expected_due_paise: 40_000, payments: [{ method: 'upi', amount_paise: 40_000 }] };
    expect((await caller()(`/invoices/${bill.id}/payments`, pay)).status).toBe(409);
    const refund = { amount_paise: 10_000, method: 'cash', reason: 'Test refund' };
    expect((await caller()(`/invoices/${bill.id}/refund`, refund)).status).toBe(201);
    expect((await summary()).outstanding_paise).toBe(0);
  });

  it('is refused by the database for other staff, and on a paid bill', async () => {
    const due = await makeBill(50_000, { encounter_id: null });
    const paid = await makeBill(50_000, {
      encounter_id: null,
      payments: [{ method: 'cash', amount_paise: 50_000 }],
    });
    const sqlText = `UPDATE dk_billing_invoices
        SET written_off_at = now(), written_off_by = $2, write_off_reason = 'Test' WHERE id = $1`;
    const by = (userId: string, id: string) =>
      asRole(s.patientApp, { userId, clinicId: a.clinicId }, (q) =>
        attempt(q, sqlText, [id, userId]),
      );
    expect(await by(a.doctorId, due.id)).toMatchObject({ code: '23514' });
    expect(await by(a.ownerId, paid.id)).toMatchObject({ code: '23514' });
    expect((await by(a.ownerId, due.id)).ok).toBe(true);
  });
});

describe('visits and days that still owe money (T-142)', () => {
  interface Owed {
    unbilled_visits: { encounter_id: string }[];
    earlier_due: { date: string; bills: number; due_paise: number }[];
    earlier_unbilled: { date: string; visits: number }[];
  }

  it('one visit gets one bill, unless the first is refunded or is for something else', async () => {
    const visit = { encounter_id: a.encounterId };
    const post = (extra: object) =>
      caller()('/invoices', {
        patient_id: a.patientId,
        ...visit,
        line_items: [{ description: 'Consult', unit_price_paise: 50_000 }],
        ...extra,
      });
    const both = await Promise.all([post({}), post({})]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.status === 409)?.body).toEqual({ error: 'visit_already_billed' });
    const dressing = [{ category: 'procedure', description: 'Dressing', unit_price_paise: 9_000 }];
    expect((await post({ line_items: dressing })).status).toBe(201);
    expect((await post({ encounter_id: null })).status).toBe(201);
  });

  it('are listed until they are billed or paid', async () => {
    const day = async () => (await caller()<Owed>(`/summary?date=${today}`)).body;
    const ids = async () => (await day()).unbilled_visits.map((v) => v.encounter_id);
    expect(await ids()).toContain(a.encounterId);
    await makeBill(50_000, { encounter_id: a.encounterId });
    expect(await ids()).not.toContain(a.encounterId);

    await s.patient`
      INSERT INTO encounters (clinic_id, patient_id, doctor_id, token_number, status, created_at)
      VALUES (${a.clinicId}, ${a.patientId}, ${a.doctorId}, 901, 'completed', now() - interval '2 days'),
             (${a.clinicId}, ${a.patientId}, ${a.doctorId}, 902, 'cancelled', now() - interval '2 days')`;
    expect((await day()).earlier_unbilled).toEqual([{ date: daysAgo(2), visits: 1 }]);

    expect((await day()).earlier_due).toEqual([]);
    await makeBill(20_000, { encounter_id: null, invoice_date: daysAgo(3) });
    await makeBill(30_000, { encounter_id: null, invoice_date: daysAgo(3) });
    expect((await day()).earlier_due).toEqual([{ date: daysAgo(3), bills: 2, due_paise: 50_000 }]);
  });
});

describe('finding a patient to bill (T-142)', () => {
  it('finds an old patient by name or phone, past the 50 newest, and never one of another clinic', async () => {
    const add = (clinicId: string, name: string, phone: string, ago: string) => s.patient`
      INSERT INTO patients (clinic_id, full_name, phone, age_years, sex, created_at)
      VALUES (${clinicId}, ${name}, ${phone}, 40, 'male', now() - ${ago}::interval)`;
    await add(a.clinicId, 'Test Oldest Quillon', '+919800009901', '400 days');
    await add(w.b.clinicId, 'Test Other Quillon', '+919800009902', '1 day');
    for (let n = 10; n < 65; n += 1) {
      await add(a.clinicId, `Test Newer ${n}`, `+9198000088${n}`, '1 hour');
    }
    const find = async (q: string) =>
      (await caller()<{ patients: { full_name: string }[] }>('/patients/search', { q })).body
        .patients;
    expect((await find('quillon')).map((p) => p.full_name)).toEqual(['Test Oldest Quillon']);
    expect((await find('9800009901')).map((p) => p.full_name)).toEqual(['Test Oldest Quillon']);
    expect((await caller()('/patients/search', { q: ' ' })).status).toBe(400);
  });
});
