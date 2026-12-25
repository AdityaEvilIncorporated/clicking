import { createDockRouter, createStaticEntitlements } from '@clinic-os/dock-sdk/server';
import type { DockEnv } from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { api, createBillingApi } from '../api';
import {
  AddPaymentsInputSchema,
  amountDuePaise,
  buildUpiUri,
  calculateDayTotals,
  calculateInvoiceTotals,
  calculateLineItemTotals,
  csvCell,
  formatGstPercent,
  formatInrFromPaise,
  formatInvoiceNumber,
  paiseToDecimalRupees,
  parseRupeesToPaise,
  todayIstDate,
} from '../api/schemas';

const ctx = {
  userId: '00000000-0000-4000-8000-00000000f001',
  clinicId: '00000000-0000-4000-8000-00000000f0c1',
};

function appWith(
  enabled: string[],
  options: {
    signedIn?: boolean;
    role?: 'owner' | 'receptionist' | 'doctor' | 'nurse';
    customApi?: ReturnType<typeof createBillingApi>;
    /** A database in which nothing is saved. */
    emptyDb?: boolean;
  } = {},
) {
  const { signedIn = true, role = 'receptionist', customApi = api, emptyDb = false } = options;
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    if (signedIn) {
      c.set('clinic', ctx);
      c.set('role', role);
    }
    if (emptyDb) {
      const tx = { execute: () => Promise.resolve([]) };
      c.set('clinicDb', {
        withClinic: (_ctx: unknown, fn: (t: unknown) => unknown) => fn(tx),
      } as never);
    }
    await next();
  });
  app.route('/api/d/billing', createDockRouter(customApi, createStaticEntitlements({ enabled })));
  return app;
}

describe('billing integer-paise math & helpers', () => {
  it('computes deterministic GST split with zero rounding leak', () => {
    // ₹100.00 x 1 @ 18% GST
    const line1 = calculateLineItemTotals({
      category: 'procedure',
      description: 'ECG',
      quantity: 1,
      unit_price_paise: 10_000,
      gst_bps: 1800,
    });
    expect(line1.taxable_paise).toBe(10_000);
    expect(line1.cgst_paise).toBe(900);
    expect(line1.sgst_paise).toBe(900);
    expect(line1.line_total_paise).toBe(11_800);

    // Odd-paisa test: ₹1.05 x 1 @ 5% GST -> total GST = 5 paise -> CGST 2 + SGST 3
    const odd = calculateLineItemTotals({
      category: 'consumable',
      description: 'Bandage',
      quantity: 1,
      unit_price_paise: 105,
      gst_bps: 500,
    });
    expect(odd.cgst_paise).toBe(2);
    expect(odd.sgst_paise).toBe(3);
    expect(odd.cgst_paise + odd.sgst_paise).toBe(5);
    expect(odd.line_total_paise).toBe(110);

    // Rollup across mixed slabs
    const inv = calculateInvoiceTotals([
      {
        category: 'consultation',
        description: 'OPD Consult',
        quantity: 1,
        unit_price_paise: 50_000,
        gst_bps: 0,
      },
      {
        category: 'procedure',
        description: 'Dressing',
        quantity: 2,
        unit_price_paise: 15_000,
        gst_bps: 1200,
      },
    ]);
    expect(inv.subtotal_paise).toBe(80_000);
    expect(inv.cgst_paise).toBe(1_800);
    expect(inv.sgst_paise).toBe(1_800);
    expect(inv.total_paise).toBe(83_600);
  });

  it('formats paise, rupees, GST%, IST dates, and sequential invoice numbers', () => {
    expect(formatInrFromPaise(50_000)).toBe('₹500');
    expect(formatInrFromPaise(11_850)).toBe('₹118.50');
    expect(formatInrFromPaise(0)).toBe('₹0');
    expect(paiseToDecimalRupees(125_05)).toBe('125.05');
    expect(parseRupeesToPaise('500')).toBe(50_000);
    expect(parseRupeesToPaise('19.99')).toBe(1_999);
    expect(parseRupeesToPaise('12.5')).toBe(1_250);
    expect(parseRupeesToPaise('-10')).toBeNull();
    expect(parseRupeesToPaise('10.123')).toBeNull();
    expect(formatGstPercent(1800)).toBe('18%');
    expect(formatGstPercent(250)).toBe('2.5%');
    expect(formatGstPercent(0)).toBe('0%');
    expect(todayIstDate(new Date('2026-12-20T19:00:00Z'))).toBe('2026-12-21');
    expect(formatInvoiceNumber('inv', '2026-12-21', 7)).toBe('INV-20261221-0007');
  });

  it('builds NPCI UPI URIs and formula-safe CSV cells', () => {
    const uri = buildUpiUri({
      vpa: 'arogyacare@upi',
      payeeName: 'Arogya Care Clinic',
      amountPaise: 59_000,
      transactionNote: 'Invoice INV-20261221-0001',
      transactionRef: 'INV-20261221-0001',
    });
    expect(uri).not.toBeNull();
    expect(uri?.startsWith('upi://pay?')).toBe(true);
    expect(uri).toContain('pa=arogyacare%40upi');
    expect(uri).toContain('am=590.00');
    expect(uri).toContain('cu=INR');

    expect(
      buildUpiUri({ vpa: 'invalid', payeeName: 'X', amountPaise: 1000, transactionNote: 'Test' }),
    ).toBeNull();
    // A clinic without a name: no name in the request, and never the name of the product.
    const nameless = buildUpiUri({
      vpa: 'arogyacare@upi',
      payeeName: ' ',
      amountPaise: 59_000,
      transactionNote: 'Invoice INV-20261221-0001',
    });
    expect(nameless).toContain('pa=arogyacare%40upi');
    expect(nameless).not.toMatch(/pn=|Clinic\+OS/);
    expect(csvCell('=SUM(A1:A2)')).toBe(`"'=SUM(A1:A2)"`);
  });

  it('rejects line items and invoice totals that exceed Postgres int4 range', () => {
    expect(() =>
      calculateLineItemTotals({
        category: 'procedure',
        description: 'Huge item',
        quantity: 100,
        unit_price_paise: 30_000_000,
        gst_bps: 0,
      }),
    ).toThrow(/int4/);

    expect(() =>
      calculateInvoiceTotals([
        {
          category: 'procedure',
          description: 'Part 1',
          quantity: 100,
          unit_price_paise: 15_000_000,
          gst_bps: 0,
        },
        {
          category: 'procedure',
          description: 'Part 2',
          quantity: 100,
          unit_price_paise: 15_000_000,
          gst_bps: 0,
        },
      ]),
    ).toThrow(/int4/);
  });

  it('returns 400 amount_overflow when invoice total exceeds Postgres int4 range', async () => {
    const enabled = appWith(['billing'], { role: 'owner' });
    const res = await enabled.request('/api/d/billing/invoices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        patient_id: '00000000-0000-4000-8000-0000000000a1',
        line_items: [
          {
            category: 'procedure',
            description: 'Overflow item',
            quantity: 100,
            unit_price_paise: 30_000_000,
            gst_bps: 0,
          },
        ],
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'amount_overflow' });
  });
});

describe('payments and day totals', () => {
  it('takes refunds off the method they were paid out by', () => {
    const totals = calculateDayTotals(
      [
        { method: 'cash', amount_paise: 30_050 },
        { method: 'upi', amount_paise: 20_000 },
        { method: 'cash', amount_paise: 5 },
        { method: 'card', amount_paise: 100 },
      ],
      [
        { method: 'cash', amount_paise: 10_000 },
        { method: 'other', amount_paise: 700 },
      ],
    );
    expect(totals.cash).toEqual({
      received_paise: 30_055,
      refunded_paise: 10_000,
      net_paise: 20_055,
    });
    expect(totals.upi.net_paise).toBe(20_000);
    expect(totals.other).toEqual({ received_paise: 0, refunded_paise: 700, net_paise: -700 });
    expect(totals.all).toEqual({
      received_paise: 50_155,
      refunded_paise: 10_700,
      net_paise: 39_455,
    });
  });

  it('knows what is still due', () => {
    expect(amountDuePaise({ status: 'part_paid', total_paise: 500, paid_paise: 200 })).toBe(300);
    expect(amountDuePaise({ status: 'paid', total_paise: 500, paid_paise: 500 })).toBe(0);
    expect(amountDuePaise({ status: 'refunded', total_paise: 500, paid_paise: 200 })).toBe(0);
  });

  it('refuses floats, zero, short cash and cash received on another method', () => {
    const ok = (payment: object) =>
      AddPaymentsInputSchema.safeParse({ expected_due_paise: 500, payments: [payment] }).success;
    expect(ok({ method: 'cash', amount_paise: 500, cash_tendered_paise: 1000 })).toBe(true);
    expect(ok({ method: 'cash', amount_paise: 500, cash_tendered_paise: 499 })).toBe(false);
    expect(ok({ method: 'upi', amount_paise: 500, cash_tendered_paise: 500 })).toBe(false);
    expect(ok({ method: 'cash', amount_paise: 0 })).toBe(false);
    expect(ok({ method: 'cash', amount_paise: 1.5 })).toBe(false);
  });

  it('lets only an owner reopen a day, and only owner or reception close one', async () => {
    const post = (role: 'receptionist' | 'doctor', path: string) =>
      appWith(['billing'], { role }).request(`/api/d/billing${path}`, { method: 'POST' });
    expect((await post('receptionist', '/day-close/reopen')).status).toBe(403);
    expect((await post('doctor', '/day-close')).status).toBe(403);
    expect((await post('receptionist', '/day-close')).status).toBe(400);
  });
});

describe('billing api guards & validation', () => {
  it('is blocked (403) for a clinic without the dock', async () => {
    const res = await appWith([]).request('/api/d/billing');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'dock_not_enabled', dock: 'billing' });
  });

  it('is 401 without a signed-in clinic', async () => {
    expect((await appWith(['billing'], { signedIn: false }).request('/api/d/billing')).status).toBe(
      401,
    );
  });

  it('answers when enabled and rejects invalid inputs and unauthorized roles', async () => {
    const enabled = appWith(['billing'], { role: 'receptionist' });
    const root = await enabled.request('/api/d/billing');
    expect(root.status).toBe(200);
    expect(await root.json()).toEqual({ dock: 'billing', ok: true });

    expect((await enabled.request('/api/d/billing/summary?date=not-a-date')).status).toBe(400);
    expect(
      (
        await enabled.request('/api/d/billing/invoices', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ line_items: [] }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await enabled.request('/api/d/billing/invoices/not-a-uuid/payments', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            expected_due_paise: 100,
            payments: [{ method: 'cash', amount_paise: 100 }],
          }),
        })
      ).status,
    ).toBe(400);
    expect((await enabled.request('/api/d/billing/invoices/not-a-uuid/receipt')).status).toBe(400);

    // Doctor cannot issue refunds (owner/receptionist only).
    const doc = appWith(['billing'], { role: 'doctor' });
    expect(
      (
        await doc.request('/api/d/billing/invoices/00000000-0000-4000-8000-000000000001/refund', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ amount_paise: 100, method: 'cash', reason: 'Test' }),
        })
      ).status,
    ).toBe(403);

    // Disabled refunds setting returns 403 even for owner.
    const noRefundsApi = createBillingApi({ settings: { allow_refunds: false } });
    const ownerNoRefund = appWith(['billing'], {
      role: 'owner',
      customApi: noRefundsApi,
      emptyDb: true,
    });
    expect(
      (
        await ownerNoRefund.request(
          '/api/d/billing/invoices/00000000-0000-4000-8000-000000000001/refund',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ amount_paise: 100, method: 'cash', reason: 'Test' }),
          },
        )
      ).status,
    ).toBe(403);
  });
});
