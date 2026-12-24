import { randomUUID } from 'node:crypto';
import {
  asRole,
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
import { todayIstDate } from '../api/schemas';

/* T-115: cash paid out of the drawer, and the day close that counts it. */

const s = openStack();
/** A second set of connections: two people at two computers. */
const s2 = openStack();
const today = todayIstDate();
let w: World;
let a: ClinicWorld;

beforeEach(async () => {
  w = await buildWorld(s);
  a = w.a;
  await setDock('fee-tally', true);
});
afterAll(async () => {
  await s.end();
  await s2.end();
});

async function setDock(dock: string, enabled: boolean) {
  for (const c of [w.a, w.b]) {
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
      VALUES (${c.clinicId}, ${dock}, ${enabled}, 'override')
      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = ${enabled}`;
    await refreshMirror(s, c.clinicId);
  }
}

function call(role: 'owner' | 'receptionist' | 'nurse' = 'receptionist', stack = s, clinic = a) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId: clinic.clinicId, userId: clinic.ownerId });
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
  cash_paid_out_paise: number;
  cash_outs: { id: string; purpose: string; paid_by: string; cancel_reason: string | null }[];
}
const summary = async (clinic = a) =>
  (await call('owner', s, clinic)<Summary>(`/summary?date=${today}`)).body;
const entry = (paise = 12_000) => ({
  id: randomUUID(),
  purpose: 'Printer paper',
  amount_paise: paise,
});
const close = (over: object = {}) => ({
  date: today,
  opening_cash_paise: 100_000,
  counted_cash_paise: 138_000,
  seen_cash_paise: 38_000,
  ...over,
});

async function takeCash() {
  const fee = await call()('/entries', {
    encounter_id: a.encounterId,
    fee_status: 'cash',
    amount_paise: 50_000,
  });
  expect(fee.status).toBe(201);
}

describe('cash paid out', () => {
  it('is taken off the expected cash, and locked once the day is closed', async () => {
    await takeCash();
    const paper = entry();
    const wrong = entry(7_000);
    expect((await call()('/cash-outs', paper)).status).toBe(201);
    expect((await call()('/cash-outs', wrong)).status).toBe(201);
    expect((await summary()).cash_paid_out_paise).toBe(19_000);

    // Cancelled with a reason, once, and kept on record.
    expect((await call()(`/cash-outs/${wrong.id}/cancel`, { reason: ' ' })).status).toBe(400);
    const reason = { reason: 'Typed twice' };
    expect((await call()(`/cash-outs/${wrong.id}/cancel`, reason)).status).toBe(200);
    expect(await call()(`/cash-outs/${wrong.id}/cancel`, reason)).toEqual({
      status: 409,
      body: { error: 'already_cancelled' },
    });
    const sum = await summary();
    expect(sum.cash_paid_out_paise).toBe(12_000);
    expect(sum.cash_outs).toHaveLength(2);
    expect(sum.cash_outs.find((e) => e.id === paper.id)).toMatchObject({
      purpose: 'Printer paper',
      paid_by: a.ownerId,
      cancel_reason: null,
    });

    // Counted before the paper was bought: refused.
    expect((await call()('/day-close', close({ seen_cash_paise: 50_000 }))).body).toEqual({
      error: 'day_changed',
    });
    const done = await call()<{ day_close: object }>('/day-close', close());
    expect(done.status).toBe(201);
    expect(done.body.day_close).toMatchObject({
      cash_received_paise: 50_000,
      cash_paid_out_paise: 12_000,
      expected_cash_paise: 138_000,
      difference_paise: 0,
    });

    const closed = { status: 409, body: { error: 'day_closed' } };
    expect(await call()('/cash-outs', entry())).toEqual(closed);
    expect(await call()(`/cash-outs/${paper.id}/cancel`, reason)).toEqual(closed);
    // Sent again after the close: it is already saved, so nothing is refused or added.
    expect((await call()('/cash-outs', paper)).status).toBe(201);
    expect((await summary()).cash_paid_out_paise).toBe(12_000);

    // The purpose and the reason are free text, so they stay out of the audit log.
    const audit = await s.patient`
      SELECT action, actor_user_id, metadata FROM audit_logs
       WHERE clinic_id = ${a.clinicId} AND action LIKE 'fee_tally.cash_%' ORDER BY occurred_at`;
    expect(audit.map((r) => r.action)).toEqual([
      'fee_tally.cash_paid_out',
      'fee_tally.cash_paid_out',
      'fee_tally.cash_out_cancelled',
    ]);
    expect(audit.every((r) => r.actor_user_id === a.ownerId)).toBe(true);
    expect(JSON.stringify(audit)).not.toMatch(/Printer|Typed/);
  });

  it('records an entry sent twice at once only once, and refuses its id for something else', async () => {
    const paper = entry();
    const both = await Promise.all([
      call('receptionist', s)('/cash-outs', paper),
      call('receptionist', s2)('/cash-outs', paper),
    ]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect((await summary()).cash_paid_out_paise).toBe(12_000);
    expect(await call()('/cash-outs', { ...paper, amount_paise: 1 })).toEqual({
      status: 409,
      body: { error: 'id_already_used' },
    });
  });

  it('is never missed by a close that runs at the same time', async () => {
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let started = () => {};
    const inserted = new Promise<void>((r) => (started = r));
    const slow = asRole(s2.patientApp, { userId: a.ownerId, clinicId: a.clinicId }, async (q) => {
      await q`INSERT INTO dk_fee_tally_cash_outs (clinic_id, amount_paise, purpose, paid_by)
              VALUES (${a.clinicId}, 5000, 'Tea', ${a.ownerId})`;
      started();
      await held;
    });
    await inserted;
    const closing = call()(
      '/day-close',
      close({ counted_cash_paise: 100_000, seen_cash_paise: 0 }),
    );
    await new Promise((r) => setTimeout(r, 200));
    release();
    await slow;
    expect(await closing).toEqual({ status: 409, body: { error: 'day_changed' } });
  });

  it('is only for the owner and the front desk, and never crosses clinics', async () => {
    expect((await call('nurse')('/cash-outs', entry())).status).toBe(403);
    const paper = entry();
    expect((await call()('/cash-outs', paper)).status).toBe(201);
    const asB = call('owner', s, w.b);
    expect((await summary(w.b)).cash_outs).toEqual([]);
    expect((await asB(`/cash-outs/${paper.id}/cancel`, { reason: 'x' })).status).toBe(404);
    expect((await asB('/cash-outs', paper)).body).toEqual({ error: 'id_already_used' });
    expect((await summary()).cash_paid_out_paise).toBe(12_000);
  });

  it('takes no new entry while billing is on, where that drawer is counted', async () => {
    await setDock('billing', true);
    expect(await call()('/cash-outs', entry())).toEqual({
      status: 409,
      body: { error: 'payments_taken_in_billing' },
    });
  });
});
