import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { withClinic } from '@clinic-os/db/client';
import { buildWorld, openStack, refreshMirror, type ClinicWorld } from '@clinic-os/db/testing';
import { createDbEntitlements, createDockRouter, type DockEnv } from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { api, visitPayments } from '../api';
import { todayIstDate } from '../api/schemas';

/* T-097: the cash day close, one payment in one place, and two people at one visit. */

const s = openStack();
const s2 = openStack();
const today = todayIstDate();
const yesterday = todayIstDate(new Date(Date.now() - 86_400_000));
let a: ClinicWorld;

beforeEach(async () => {
  a = (await buildWorld(s)).a;
});
afterAll(async () => {
  await s.end();
  await s2.end();
});

function caller(role: 'owner' | 'receptionist' = 'owner', stack = s) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId: a.clinicId, userId: a.ownerId });
    c.set('role', role);
    c.set('db', stack.orm('patientApp'));
    await next();
  });
  app.route(
    '/api/d/fee-tally',
    createDockRouter(api, createDbEntitlements(stack.orm('controlApp'))),
  );
  return async <T = Record<string, unknown>>(path: string, body?: object) => {
    const res = await app.request(`/api/d/fee-tally${path}`, {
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
interface Summary {
  totals: { cash_paise: number; upi_paise: number; pending_paise: number };
  unpaid: unknown[];
  day_closed: boolean;
  billing_active: boolean;
}
const summary = async (date = today) => (await caller()<Summary>(`/summary?date=${date}`)).body;
const fee = (fee_status: string, seen_status?: string) => ({
  encounter_id: a.encounterId,
  fee_status,
  amount_paise: 50_000,
  ...(seen_status ? { seen_status } : {}),
});
async function setBilling(enabled: boolean) {
  await s.control`
    INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
    VALUES (${a.clinicId}, 'billing', ${enabled}, 'override')
    ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = ${enabled}`;
  await refreshMirror(s, a.clinicId);
}

describe('fee tally day close', () => {
  it('checks the count, needs a note for a difference, locks the day, and an owner reopens it', async () => {
    expect((await caller()('/entries', fee('cash'))).status).toBe(201);
    const close = {
      date: today,
      opening_cash_paise: 20_000,
      counted_cash_paise: 69_000,
      seen_cash_paise: 50_000,
    };
    const desk = caller('receptionist');
    expect((await desk('/day-close', { ...close, seen_cash_paise: 0 })).body.error).toBe(
      'day_changed',
    );
    expect((await desk('/day-close', close)).body).toEqual({
      error: 'note_required',
      difference_paise: -1_000,
    });
    const done = await desk<{ day_close: object }>('/day-close', { ...close, note: '₹10 short' });
    expect(done.body.day_close).toMatchObject({
      expected_cash_paise: 70_000,
      difference_paise: -1_000,
    });
    expect((await summary()).day_closed).toBe(true);

    expect(await desk('/entries', fee('upi'))).toEqual({
      status: 409,
      body: { error: 'day_closed' },
    });
    await expect(
      s.patient`DELETE FROM dk_fee_tally_entries WHERE clinic_id = ${a.clinicId}`,
    ).rejects.toMatchObject({ constraint_name: 'dk_fee_tally_day_open' });

    const reopen = { date: today, reason: 'Wrong count' };
    expect((await desk('/day-close/reopen', reopen)).status).toBe(403);
    expect((await caller()('/day-close/reopen', reopen)).status).toBe(200);
    expect((await desk('/entries', fee('upi'))).status).toBe(201);
    const audit = await s.patient`
      SELECT action FROM audit_logs
       WHERE clinic_id = ${a.clinicId} AND action LIKE 'day_close.%' ORDER BY occurred_at`;
    expect(audit.map((r) => r.action)).toEqual(['day_close.completed', 'day_close.reopened']);
  });

  it('counts a fee once, on the day the money came in, also after a correction', async () => {
    await s.patient`UPDATE encounters SET created_at = now() - interval '1 day' WHERE id = ${a.encounterId}`;
    expect((await caller()('/entries', fee('cash'))).status).toBe(201);
    expect((await summary()).totals.cash_paise).toBe(50_000);
    const visitDay = await summary(yesterday);
    expect(visitDay.totals).toMatchObject({ cash_paise: 0, pending_paise: 0 });

    await s.patient`
      UPDATE dk_fee_tally_entries SET recorded_at = now() - interval '1 day' WHERE clinic_id = ${a.clinicId}`;
    expect((await caller()('/entries', fee('upi', 'cash'))).status).toBe(201);
    expect((await summary(yesterday)).totals).toMatchObject({ cash_paise: 0, upi_paise: 50_000 });
    expect((await summary()).totals.upi_paise).toBe(0);
  });

  it('lets only one of two people take the fee for a visit', async () => {
    const both = await Promise.all([
      caller('receptionist', s)('/entries', fee('cash', 'due')),
      caller('receptionist', s2)('/entries', fee('upi', 'due')),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.status === 409)?.body).toEqual({ error: 'fee_changed' });
  });
});

describe('one payment, one place', () => {
  it('takes no payments while billing is on, and says so', async () => {
    await setBilling(true);
    expect(await caller()('/entries', fee('cash'))).toEqual({
      status: 409,
      body: { error: 'payments_taken_in_billing' },
    });
    expect(
      await withClinic(
        s.orm('patientApp'),
        { clinicId: a.clinicId, userId: a.ownerId },
        async (tx) => ({
          result: await visitPayments.record(tx, {
            clinicId: a.clinicId,
            encounterId: a.encounterId,
            patientId: a.patientId,
            userId: a.ownerId,
            amountPaise: 50_000,
            payments: [{ method: 'cash', amountPaise: 50_000 }],
          }),
          // The refusal leaves the caller's transaction usable.
          saved: await visitPayments.saved(tx, a.clinicId, [a.encounterId]),
        }),
      ),
    ).toEqual({ result: { error: 'payments_taken_in_billing' }, saved: [] });
    const sum = await summary();
    expect(sum.billing_active).toBe(true);
    expect(sum.unpaid).toEqual([]);
    expect(sum.totals).toMatchObject({ cash_paise: 0, pending_paise: 0 });
  });

  it('leaves out a visit that billing took money for, also after billing is off again', async () => {
    const invoiceId = randomUUID();
    await s.patient`
      INSERT INTO event_outbox (clinic_id, type, idempotency_key, payload)
      VALUES (${a.clinicId}, 'invoice.paid', ${`billing:${invoiceId}:payment:${randomUUID()}`},
              ${s.patient.json({ invoice_id: invoiceId, encounter_id: a.encounterId })})`;
    expect((await summary()).unpaid).toEqual([]);
    expect(await caller()('/entries', fee('cash'))).toEqual({
      status: 409,
      body: { error: 'visit_paid_in_billing' },
    });
  });
});

describe('fee tally 0002 carry-over', () => {
  it('keeps closed days closed and every entry as it was', async () => {
    const next = await readFile(
      fileURLToPath(new URL('../db/migrations/0002_day_close.sql', import.meta.url)),
      'utf8',
    );
    const rollback = new Error('rollback');
    await s.patient
      .begin(async (q) => {
        await q`DROP TRIGGER dk_fee_tally_entries_check ON dk_fee_tally_entries`;
        await q`DROP TABLE dk_fee_tally_day_closes`;
        await q`DROP FUNCTION dk_fee_tally_assert_day_open, dk_fee_tally_check_entry, dk_fee_tally_check_reopen`;
        await q`INSERT INTO dk_fee_tally_entries (clinic_id, encounter_id, patient_id, fee_status, amount_paise,
                                                  recorded_by, recorded_at, closed_at, closed_by)
                VALUES (${a.clinicId}, ${a.encounterId}, ${a.patientId}, 'cash', 50000, ${a.ownerId},
                        '2026-12-20T10:00:00+05:30', '2026-12-20T20:00:00+05:30', ${a.doctorId})`;
        const entries = () => q`SELECT * FROM dk_fee_tally_entries ORDER BY id`;
        const before = [...(await entries())];
        await q.unsafe(next);
        expect([...(await entries())]).toEqual(before);
        const closes = await q`
          SELECT business_date::text AS day, carried_over, cash_received_paise::int AS cash,
                 counted_cash_paise, closed_by
            FROM dk_fee_tally_day_closes WHERE clinic_id = ${a.clinicId}`;
        expect([...closes]).toEqual([
          {
            day: '2026-12-20',
            carried_over: true,
            cash: 50_000,
            counted_cash_paise: null,
            closed_by: a.doctorId,
          },
        ]);
        throw rollback;
      })
      .catch((err: unknown) => {
        if (err !== rollback) throw err;
      });
  });
});
