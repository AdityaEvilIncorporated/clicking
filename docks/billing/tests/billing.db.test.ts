import { buildWorld, openStack, refreshMirror, type World } from '@clinic-os/db/testing';
import { createDbEntitlements, createDockRouter, type DockEnv } from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBillingApi } from '../api';
import { todayIstDate } from '../api/schemas';

const s = openStack();
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
  await s.control`
    INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
    VALUES (${w.a.clinicId}, 'billing', true, 'override')
    ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
  await refreshMirror(s, w.a.clinicId);
});

afterAll(async () => {
  await s.end();
});

function appFor(
  clinicId: string,
  userId: string,
  role: 'owner' | 'receptionist' | 'doctor' = 'receptionist',
) {
  const app = new Hono<DockEnv>();
  const db = s.orm('patientApp');
  const controlDb = s.orm('controlApp');
  const billingApi = createBillingApi({
    clinicName: 'Arogya Test Clinic',
    settings: {
      clinic_gstin: '27ABCDE1234F1Z5',
      default_gst_bps: 0,
      upi_vpa: 'arogyacare@upi',
      upi_payee_name: 'Arogya Test Clinic',
      invoice_prefix: 'INV',
      allow_refunds: true,
    },
  });

  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId, userId });
    c.set('role', role);
    c.set('db', db);
    c.set('clinicPeople', async () => [{ id: w.a.ownerId, name: 'Dr. Owner', cabin: 'Cabin 1' }]);
    await next();
  });
  app.route('/api/d/billing', createDockRouter(billingApi, createDbEntitlements(controlDb)));
  return app;
}

describe('billing DB end-to-end', () => {
  it('issues itemized GST invoices, settles due invoice with outbox event, enforces refund cap, and returns receipt + UPI URI', async () => {
    const app = appFor(w.a.clinicId, w.a.ownerId, 'owner');
    const date = todayIstDate();

    // 1. Issue itemized DUE invoice (Consult ₹500 @ 0% + ECG ₹300 @ 18% GST = ₹854)
    const create1 = await app.request('/api/d/billing/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        patient_id: w.a.patientId,
        encounter_id: w.a.encounterId,
        invoice_date: date,
        line_items: [
          {
            category: 'consultation',
            description: 'OPD Consultation',
            quantity: 1,
            unit_price_paise: 50_000,
            gst_bps: 0,
          },
          {
            category: 'procedure',
            description: 'ECG',
            quantity: 1,
            unit_price_paise: 30_000,
            gst_bps: 1800,
          },
        ],
      }),
    });
    expect(create1.status).toBe(201);
    const body1 = (await create1.json()) as {
      invoice: {
        id: string;
        invoice_number: string;
        status: string;
        subtotal_paise: number;
        cgst_paise: number;
        sgst_paise: number;
        total_paise: number;
      };
    };
    expect(body1.invoice.invoice_number).toBe(`INV-${date.replaceAll('-', '')}-0001`);
    expect(body1.invoice.status).toBe('due');
    expect(body1.invoice.subtotal_paise).toBe(80_000);
    expect(body1.invoice.cgst_paise).toBe(2_700);
    expect(body1.invoice.sgst_paise).toBe(2_700);
    expect(body1.invoice.total_paise).toBe(85_400);

    // 2. Receipt for DUE invoice contains upi://pay URI with exact integer amount
    const rec1 = await app.request(`/api/d/billing/invoices/${body1.invoice.id}/receipt`);
    expect(rec1.status).toBe(200);
    const recBody = (await rec1.json()) as {
      receipt: { upi_uri: string | null; clinic_gstin: string | null; line_items: unknown[] };
    };
    expect(recBody.receipt.clinic_gstin).toBe('27ABCDE1234F1Z5');
    expect(recBody.receipt.upi_uri).toContain('upi://pay?');
    expect(recBody.receipt.upi_uri).toContain('am=854.00');
    expect(recBody.receipt.line_items).toHaveLength(2);

    // 3. Refunding a DUE invoice fails with 409 refund_exceeds_paid
    const badDueRefund = await app.request(`/api/d/billing/invoices/${body1.invoice.id}/refund`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount_paise: 100, method: 'cash', reason: 'Not paid yet' }),
    });
    expect(badDueRefund.status).toBe(409);

    // 4. Settle via UPI -> emits invoice.paid outbox row
    const settleRes = await app.request(`/api/d/billing/invoices/${body1.invoice.id}/payments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        expected_due_paise: 85_400,
        payments: [{ method: 'upi', amount_paise: 85_400, reference: 'UTR-TEST-001' }],
      }),
    });
    expect(settleRes.status).toBe(201);

    const outbox = await s.patient`
      SELECT type, payload FROM event_outbox
       WHERE clinic_id = ${w.a.clinicId} AND type = 'invoice.paid'
         AND idempotency_key LIKE ${`billing:${body1.invoice.id}:payment:%`}`;
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.payload).toMatchObject({
      invoice_id: body1.invoice.id,
      amount_paise: 85_400,
      currency: 'INR',
      method: 'upi',
    });

    // 5. Partial refund ₹300 succeeds -> partially_refunded
    const refund1 = await app.request(`/api/d/billing/invoices/${body1.invoice.id}/refund`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount_paise: 30_000, method: 'upi', reason: 'ECG cancelled' }),
    });
    expect(refund1.status).toBe(201);
    const refund1Body = (await refund1.json()) as {
      invoice: { status: string; remaining_paid_paise: number };
    };
    expect(refund1Body.invoice.status).toBe('partially_refunded');
    expect(refund1Body.invoice.remaining_paid_paise).toBe(55_400);

    // 6. Over-refund ₹600 (> ₹554 remaining) blocked with 409
    const overRefund = await app.request(`/api/d/billing/invoices/${body1.invoice.id}/refund`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount_paise: 60_000, method: 'cash', reason: 'Too much' }),
    });
    expect(overRefund.status).toBe(409);

    // 7. Remaining refund ₹554 succeeds -> refunded
    const refund2 = await app.request(`/api/d/billing/invoices/${body1.invoice.id}/refund`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount_paise: 55_400, method: 'cash', reason: 'Full refund' }),
    });
    expect(refund2.status).toBe(201);
    const refund2Body = (await refund2.json()) as {
      invoice: { status: string; remaining_paid_paise: number };
    };
    expect(refund2Body.invoice.status).toBe('refunded');
    expect(refund2Body.invoice.remaining_paid_paise).toBe(0);

    // 7b. Receipt for a fully refunded invoice omits upi_uri (null).
    const refundedRec = await app.request(`/api/d/billing/invoices/${body1.invoice.id}/receipt`);
    expect(refundedRec.status).toBe(200);
    const refundedRecBody = (await refundedRec.json()) as {
      receipt: { upi_uri: string | null };
    };
    expect(refundedRecBody.receipt.upi_uri).toBeNull();

    // 8. Second invoice gets sequential #0002 & immediate cash settlement
    const create2 = await app.request('/api/d/billing/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        patient_id: w.a.patientId,
        invoice_date: date,
        payments: [{ method: 'cash', amount_paise: 30_000 }],
        line_items: [
          {
            category: 'consultation',
            description: 'Follow-up Consult',
            quantity: 1,
            unit_price_paise: 30_000,
            gst_bps: 0,
          },
        ],
      }),
    });
    expect(create2.status).toBe(201);
    const body2 = (await create2.json()) as { invoice: { invoice_number: string; status: string } };
    expect(body2.invoice.invoice_number).toBe(`INV-${date.replaceAll('-', '')}-0002`);
    expect(body2.invoice.status).toBe('paid');

    // 9. GET /summary totals match exact integer paise
    const sumRes = await app.request(`/api/d/billing/summary?date=${date}`);
    expect(sumRes.status).toBe(200);
    const sum = (await sumRes.json()) as {
      totals: Record<string, { received_paise: number; refunded_paise: number; net_paise: number }>;
      outstanding_paise: number;
      invoices: { patient_code: string; doctor_id: string | null; doctor_name: string | null }[];
      by_doctor: {
        doctor_id: string | null;
        doctor_name: string;
        bill_count: number;
        billed_paise: number;
      }[];
    };
    // Paid by UPI, refunded ₹300 by UPI and ₹554 in cash: each refund comes off the method it left by.
    expect(sum.totals.upi).toEqual({
      received_paise: 85_400,
      refunded_paise: 30_000,
      net_paise: 55_400,
    });
    expect(sum.totals.cash).toEqual({
      received_paise: 30_000,
      refunded_paise: 55_400,
      net_paise: -25_400,
    });
    expect(sum.totals.all).toEqual({
      received_paise: 115_400,
      refunded_paise: 85_400,
      net_paise: 30_000,
    });
    expect(sum.outstanding_paise).toBe(0);
    expect(sum.invoices.every((inv) => /^[A-Z0-9]{1,6}-\d{4,}$/.test(inv.patient_code))).toBe(true);
    expect(sum.by_doctor.length).toBeGreaterThan(0);

    // Search by Patient ID finds the patient and returns patient_code.
    const firstCode = sum.invoices[0]?.patient_code ?? '';
    const searchRes = await app.request('/api/d/billing/patients/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q: firstCode }),
    });
    expect(searchRes.status).toBe(200);
    expect(
      ((await searchRes.json()) as { patients: { patient_code: string }[] }).patients[0]
        ?.patient_code,
    ).toBe(firstCode);
  });
});
