import { randomUUID } from 'node:crypto';
import { withClinic } from '@clinic-os/db/client';
import { buildWorld, openStack, type World } from '@clinic-os/db/testing';
import {
  createCapabilityRegistry,
  createDbEntitlements,
  createDockRouter,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, registerFeeTallyCapabilities } from '../api';
import { todayIstDate } from '../api/schemas';
import { manifest } from '../manifest';

const s = openStack();
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
});

afterAll(async () => {
  await s.end();
});

function appFor(
  clinicId: string,
  userId: string,
  role: 'owner' | 'receptionist' = 'receptionist',
  stack = s,
) {
  const app = new Hono<DockEnv>();
  const db = stack.orm('patientApp');
  const controlDb = s.orm('controlApp');
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId, userId });
    c.set('role', role);
    c.set('db', db);
    await next();
  });
  app.route('/api/d/fee-tally', createDockRouter(api, createDbEntitlements(controlDb)));
  return app;
}

describe('fee-tally DB end-to-end', () => {
  it('records payments via capability, computes totals & unpaid list, and locks day close', async () => {
    const secondEncounter = randomUUID();
    await s.patient`
      INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status)
      VALUES (${secondEncounter}, ${w.a.clinicId}, ${w.a.patientId}, ${w.a.doctorId}, 2, 'waiting')`;

    // 1. Invoke Port 5 payments.record capability for the first encounter (as reception check-in does).
    const db = s.orm('patientApp');
    const registry = createCapabilityRegistry([manifest]);
    registerFeeTallyCapabilities(registry, (clinicId, fn) =>
      withClinic(db, { clinicId, userId: w.a.ownerId }, fn),
    );
    const recordPayment = registry.resolve('payments.record', new Set(['fee-tally']));
    expect(recordPayment).not.toBeNull();
    if (!recordPayment) throw new Error('expected payments.record capability');
    const capRes = await recordPayment({
      clinicId: w.a.clinicId,
      encounterId: w.a.encounterId,
      patientId: w.a.patientId,
      method: 'upi',
      amountPaise: 50_000,
    });
    expect(capRes.recorded).toBe(true);
    expect(capRes.receiptId).toMatch(/^FT-\d{8}-/);

    // Verify invoice.paid outbox row was emitted in patient DB.
    const outboxRows = await s.patient`
      SELECT type, payload FROM event_outbox
       WHERE clinic_id = ${w.a.clinicId} AND type = 'invoice.paid'`;
    expect(outboxRows.length).toBeGreaterThanOrEqual(1);
    expect(outboxRows[0]?.payload).toMatchObject({
      encounter_id: w.a.encounterId,
      amount_paise: 50_000,
      currency: 'INR',
      method: 'upi',
    });

    // 2. GET /summary shows 1 UPI paid + 1 unpaid visit.
    const clinicApp = appFor(w.a.clinicId, w.a.ownerId, 'owner');
    const date = todayIstDate();
    const sum1 = await clinicApp.request(`/api/d/fee-tally/summary?date=${date}`);
    expect(sum1.status).toBe(200);
    const body1 = (await sum1.json()) as {
      totals: {
        total_paise: number;
        cash_paise: number;
        upi_paise: number;
        unpaid_count: number;
      };
      unpaid: Array<{ encounter_id: string }>;
    };
    expect(body1.totals.upi_paise).toBe(50_000);
    expect(body1.totals.total_paise).toBe(50_000);
    expect(body1.totals.unpaid_count).toBeGreaterThanOrEqual(1);
    expect(body1.unpaid.some((u) => u.encounter_id === secondEncounter)).toBe(true);

    // 3. Settle second encounter via POST /entries (Cash ₹700).
    const postEntry = await clinicApp.request('/api/d/fee-tally/entries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        encounter_id: secondEncounter,
        fee_status: 'cash',
        amount_paise: 70_000,
      }),
    });
    expect(postEntry.status).toBe(201);

    // 4. Close the day via POST /day-close and verify summary reflects locked state.
    const closeRes = await clinicApp.request('/api/d/fee-tally/day-close', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        date,
        opening_cash_paise: 100_000,
        counted_cash_paise: 170_000,
        seen_cash_paise: 70_000,
      }),
    });
    expect(closeRes.status).toBe(201);
    const closeBody = (await closeRes.json()) as { day_close: Record<string, unknown> };
    expect(closeBody.day_close).toMatchObject({
      cash_received_paise: 70_000,
      expected_cash_paise: 170_000,
      difference_paise: 0,
    });

    const sum2 = await clinicApp.request(`/api/d/fee-tally/summary?date=${date}`);
    expect(sum2.status).toBe(200);
    const body2 = (await sum2.json()) as { day_closed: boolean; unpaid: unknown[] };
    expect(body2.day_closed).toBe(true);
    expect(body2.unpaid).toEqual([]);
  });
});
