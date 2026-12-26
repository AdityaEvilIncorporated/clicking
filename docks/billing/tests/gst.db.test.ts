import { withClinic } from '@clinic-os/db/client';
import { buildWorld, openStack, refreshMirror, type World } from '@clinic-os/db/testing';
import { createDbEntitlements, createDockRouter, type DockEnv } from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createBillingApi } from '../api';
import { todayIstDate } from '../api/schemas';
import { visitPayments } from '../api/visit-payments';

const s = openStack();
let w: World;

beforeEach(async () => {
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

async function putBillingSetting(key: string, value: unknown) {
  await s.patient`
    INSERT INTO dock_settings (clinic_id, dock_id, key, value, updated_by)
    VALUES (${w.a.clinicId}, 'billing', ${key}, ${JSON.stringify(value)}::text::jsonb, ${w.a.ownerId})
    ON CONFLICT (clinic_id, dock_id, key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by`;
}

function appFor(clinicGstin = '27ABCDE1234F1Z5') {
  const app = new Hono<DockEnv>();
  const db = s.orm('patientApp');
  const controlDb = s.orm('controlApp');
  const billingApi = createBillingApi({
    clinicName: 'Arogya Test Clinic',
    settings: {
      clinic_gstin: clinicGstin,
      default_gst_bps: 0,
      upi_vpa: 'arogyacare@upi',
      upi_payee_name: 'Arogya Test Clinic',
      invoice_prefix: 'INV',
      allow_refunds: true,
    },
  });

  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId: w.a.clinicId, userId: w.a.ownerId });
    c.set('role', 'owner');
    c.set('db', db);
    await next();
  });
  app.route('/api/d/billing', createDockRouter(billingApi, createDbEntitlements(controlDb)));
  return app;
}

describe('billing GST API & visitPayments capability (T-158)', () => {
  it('computes inclusive GST on POST /invoices with zero 1-paisa drift and keeps receipt non-GST when clinic_gstin is null', async () => {
    const app = appFor('27ABCDE1234F1Z5');
    const date = todayIstDate();

    // 1. Inclusive ₹100 @ 18% and qty=2 @ ₹100 @ 18% -> exact ₹300 total
    const inclRes = await app.request('/api/d/billing/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        patient_id: w.a.patientId,
        encounter_id: null,
        invoice_date: date,
        gst_mode: 'inclusive',
        clinic_gstin: '27ABCDE1234F1Z5',
        line_items: [
          {
            category: 'consultation',
            description: 'OPD Consultation',
            quantity: 1,
            unit_price_paise: 100_00,
            gst_bps: 1800,
          },
          {
            category: 'procedure',
            description: 'Dressing',
            quantity: 2,
            unit_price_paise: 100_00,
            gst_bps: 1800,
          },
        ],
      }),
    });
    expect(inclRes.status).toBe(201);
    const inclBody = (await inclRes.json()) as {
      invoice: {
        id: string;
        total_paise: number;
        subtotal_paise: number;
        cgst_paise: number;
        sgst_paise: number;
        line_items: {
          quantity: number;
          description: string;
          unit_price_paise: number;
          taxable_paise: number;
          line_total_paise: number;
        }[];
      };
    };
    expect(inclBody.invoice.total_paise).toBe(300_00);
    expect(
      inclBody.invoice.subtotal_paise + inclBody.invoice.cgst_paise + inclBody.invoice.sgst_paise,
    ).toBe(300_00);
    expect(inclBody.invoice.line_items[0]?.line_total_paise).toBe(100_00);
    expect(inclBody.invoice.line_items[1]).toMatchObject({
      quantity: 2,
      description: 'Dressing',
      taxable_paise: 2 * (inclBody.invoice.line_items[1]?.unit_price_paise ?? 0),
      line_total_paise: 200_00,
    });

    // 2. Non-GST invoice (clinic_gstin: null, gst_bps: 0) does NOT fall back to clinic GSTIN on receipt
    const plainRes = await app.request('/api/d/billing/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        patient_id: w.a.patientId,
        encounter_id: null,
        invoice_date: date,
        clinic_gstin: null,
        line_items: [
          {
            category: 'consultation',
            description: 'OPD Consultation',
            quantity: 1,
            unit_price_paise: 500_00,
            gst_bps: 0,
          },
        ],
      }),
    });
    expect(plainRes.status).toBe(201);
    const plainBody = (await plainRes.json()) as {
      invoice: { id: string; clinic_gstin: string | null };
    };
    expect(plainBody.invoice.clinic_gstin).toBeNull();

    const recRes = await app.request(`/api/d/billing/invoices/${plainBody.invoice.id}/receipt`);
    expect(recRes.status).toBe(200);
    const recBody = (await recRes.json()) as { receipt: { clinic_gstin: string | null } };
    expect(recBody.receipt.clinic_gstin).toBeNull();
  });

  it('implements visitPayments.gstConfig, record (exclusive/inclusive/applyGst=false/open GST bill), and saved metadata', async () => {
    await putBillingSetting('gst_enabled', true);
    await putBillingSetting('default_gst_rate', '18');
    await putBillingSetting('gst_mode', 'exclusive');
    await putBillingSetting('clinic_gstin', '27ABCDE1234F1Z5');

    const db = s.orm('patientApp');

    const cfg = await withClinic(db, { clinicId: w.a.clinicId, userId: w.a.ownerId }, (tx) =>
      visitPayments.gstConfig
        ? visitPayments.gstConfig(tx, w.a.clinicId)
        : Promise.resolve(undefined),
    );
    expect(cfg).toEqual({
      enabled: true,
      defaultGstBps: 1800,
      gstMode: 'exclusive',
      clinicGstin: '27ABCDE1234F1Z5',
    });

    // 1. Open GST due consultation bill created via reception capability (500 + 18% = 590), then settled via base fee + applyGst: true
    const dueRes = await withClinic(db, { clinicId: w.a.clinicId, userId: w.a.ownerId }, (tx) =>
      visitPayments.record(tx, {
        clinicId: w.a.clinicId,
        userId: w.a.ownerId,
        patientId: w.a.patientId,
        encounterId: w.a.encounterId,
        amountPaise: 500_00,
        applyGst: true,
        gstBps: 1800,
        payments: [],
      }),
    );
    expect(dueRes).toMatchObject({
      error: null,
      subtotalPaise: 500_00,
      gstPaise: 90_00,
      totalPaise: 590_00,
    });
    expect(dueRes.invoiceNumber).toMatch(/^INV-/);

    const settleRes = await withClinic(db, { clinicId: w.a.clinicId, userId: w.a.ownerId }, (tx) =>
      visitPayments.record(tx, {
        clinicId: w.a.clinicId,
        userId: w.a.ownerId,
        patientId: w.a.patientId,
        encounterId: w.a.encounterId,
        amountPaise: 500_00,
        applyGst: true,
        gstBps: 1800,
        payments: [{ method: 'upi', amountPaise: 590_00 }],
      }),
    );
    expect(settleRes).toEqual({ error: null });

    const saved = await withClinic(db, { clinicId: w.a.clinicId, userId: w.a.ownerId }, (tx) =>
      visitPayments.saved(tx, w.a.clinicId, [w.a.encounterId]),
    );
    expect(saved[0]).toMatchObject({
      encounterId: w.a.encounterId,
      amountPaise: 590_00,
      duePaise: 0,
      invoiceId: dueRes.invoiceId,
      invoiceNumber: dueRes.invoiceNumber,
      subtotalPaise: 500_00,
      gstPaise: 90_00,
      totalPaise: 590_00,
    });

    // 2. Second visit with applyGst: false leaves clinic_gstin null even when clinic has gst_enabled: true
    const [enc2] = await s.patient<{ id: string }[]>`
      INSERT INTO encounters (clinic_id, patient_id, doctor_id, token_number, status)
      VALUES (${w.a.clinicId}, ${w.a.patientId}, ${w.a.doctorId}, 991, 'waiting')
      RETURNING id`;
    expect(enc2).toBeDefined();
    if (!enc2) return;

    const noGstRes = await withClinic(db, { clinicId: w.a.clinicId, userId: w.a.ownerId }, (tx) =>
      visitPayments.record(tx, {
        clinicId: w.a.clinicId,
        userId: w.a.ownerId,
        patientId: w.a.patientId,
        encounterId: enc2.id,
        amountPaise: 500_00,
        applyGst: false,
        payments: [{ method: 'cash', amountPaise: 500_00 }],
      }),
    );
    expect(noGstRes).toMatchObject({
      error: null,
      subtotalPaise: 500_00,
      gstPaise: 0,
      totalPaise: 500_00,
    });
    expect(noGstRes.invoiceId).toBeTruthy();
    const [invRow] = await s.patient<{ clinic_gstin: string | null }[]>`
      SELECT clinic_gstin FROM dk_billing_invoices WHERE id = ${noGstRes.invoiceId ?? ''}::uuid`;
    expect(invRow?.clinic_gstin).toBeNull();
  });

  it('charges no GST without a GST number', async () => {
    const res = await appFor('').request('/api/d/billing/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        patient_id: w.a.patientId,
        encounter_id: null,
        line_items: [
          {
            category: 'procedure',
            description: 'Dressing',
            quantity: 1,
            unit_price_paise: 100_00,
            gst_bps: 1800,
          },
        ],
      }),
    });
    expect([res.status, await res.json()]).toEqual([409, { error: 'gstin_required' }]);

    await putBillingSetting('gst_enabled', true);
    await putBillingSetting('default_gst_rate', '18');
    const ids = { clinicId: w.a.clinicId, userId: w.a.ownerId };
    const db = s.orm('patientApp');
    const cfg = await withClinic(db, ids, async (tx) =>
      visitPayments.gstConfig?.(tx, w.a.clinicId),
    );
    expect(cfg).toBeNull();
    const fee = await withClinic(db, ids, (tx) =>
      visitPayments.record(tx, {
        ...ids,
        patientId: w.a.patientId,
        encounterId: w.a.encounterId,
        amountPaise: 500_00,
        applyGst: true,
        gstBps: 1800,
        payments: [{ method: 'cash', amountPaise: 500_00 }],
      }),
    );
    expect(fee).toMatchObject({ error: null, gstPaise: 0, totalPaise: 500_00 });
  });
});
