import jsQR from 'jsqr';
import { DockProvider, DockRoute } from '@clinic-os/dock-sdk/react';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { calculateDayTotals, type PaymentMethod } from '../api/schemas';
import { ui } from '../ui';
import { BillingPage } from '../ui/BillingPage';
import { NewBillDialog } from '../ui/NewBillDialog';
import { ReceiptDialog } from '../ui/ReceiptDialog';
import { generateQrMatrix, qrMatrixToSvgPath } from '../ui/qr';
import { emptyPaymentDraft, errorText, readPaymentDraft } from '../ui/money';
import type { BillingPaymentDto, BillingReceiptDto, BillingSummaryDto } from '../ui/types';

async function html(node: React.ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return new Response(prelude).text();
}

const payment = (method: PaymentMethod, amount: number): BillingPaymentDto => ({
  id: `${method}-${amount}`,
  invoice_id: '00000000-0000-4000-8000-00000000i001',
  method,
  amount_paise: amount,
  cash_tendered_paise: null,
  reference: null,
  received_by: '00000000-0000-4000-8000-00000000u001',
  received_at: '2026-12-21T09:16:00.000Z',
  received_on: '2026-12-21',
});

const SAMPLE_SUMMARY: BillingSummaryDto = {
  ok: true,
  date: '2026-12-21',
  clinic_name: 'Arogya Care',
  config: {
    clinic_gstin: '27ABCDE1234F1Z5',
    default_gst_bps: 0,
    upi_vpa: 'arogyacare@upi',
    upi_payee_name: 'Arogya Care',
    invoice_prefix: 'INV',
    allow_refunds: true,
  },
  totals: calculateDayTotals(
    [
      { method: 'cash', amount_paise: 60_000 },
      { method: 'upi', amount_paise: 94_400 },
    ],
    [{ method: 'cash', amount_paise: 10_000 }],
  ),
  outstanding_paise: 40_000,
  day_payments: [],
  day_refunds: [],
  day_close: null,
  can_reopen_day: false,
  invoices: [
    {
      id: '00000000-0000-4000-8000-00000000i001',
      clinic_id: '00000000-0000-4000-8000-00000000c001',
      encounter_id: '00000000-0000-4000-8000-00000000e001',
      patient_id: '00000000-0000-4000-8000-00000000p001',
      patient_name: 'Test Ramesh Verma',
      patient_phone: '+919820100001',
      token_number: 14,
      invoice_number: 'INV-20261221-0001',
      invoice_date: '2026-12-21',
      seq_number: 1,
      status: 'paid',
      clinic_gstin: '27ABCDE1234F1Z5',
      subtotal_paise: 80_000,
      cgst_paise: 7_200,
      sgst_paise: 7_200,
      total_paise: 94_400,
      paid_paise: 94_400,
      refunded_paise: 0,
      due_paise: 0,
      remaining_paid_paise: 94_400,
      note: null,
      issued_at: '2026-12-21T09:15:00.000Z',
      paid_at: '2026-12-21T09:16:00.000Z',
      upi_uri:
        'upi://pay?pa=arogyacare%40upi&pn=Arogya+Care&am=944.00&cu=INR&tn=Invoice+INV-20261221-0001',
      line_items: [
        {
          id: '00000000-0000-4000-8000-00000000l001',
          invoice_id: '00000000-0000-4000-8000-00000000i001',
          category: 'consultation',
          description: 'OPD Consult + ECG',
          quantity: 1,
          unit_price_paise: 80_000,
          gst_bps: 1800,
          taxable_paise: 80_000,
          cgst_paise: 7_200,
          sgst_paise: 7_200,
          line_total_paise: 94_400,
          sort_order: 0,
        },
      ],
      payments: [payment('cash', 50_000), payment('upi', 44_400)],
      refunds: [],
    },
    {
      id: '00000000-0000-4000-8000-00000000i002',
      clinic_id: '00000000-0000-4000-8000-00000000c001',
      encounter_id: null,
      patient_id: '00000000-0000-4000-8000-00000000p002',
      patient_name: 'Test Kabir Joshi',
      patient_phone: '+919820100002',
      token_number: null,
      invoice_number: 'INV-20261221-0002',
      invoice_date: '2026-12-21',
      seq_number: 2,
      status: 'part_paid',
      clinic_gstin: '27ABCDE1234F1Z5',
      subtotal_paise: 50_000,
      cgst_paise: 0,
      sgst_paise: 0,
      total_paise: 50_000,
      paid_paise: 10_000,
      refunded_paise: 0,
      due_paise: 40_000,
      remaining_paid_paise: 10_000,
      note: null,
      issued_at: '2026-12-21T09:40:00.000Z',
      paid_at: null,
      upi_uri:
        'upi://pay?pa=arogyacare%40upi&pn=Arogya+Care&am=500.00&cu=INR&tn=Invoice+INV-20261221-0002',
      line_items: [
        {
          id: '00000000-0000-4000-8000-00000000l002',
          invoice_id: '00000000-0000-4000-8000-00000000i002',
          category: 'consultation',
          description: 'OPD Consult',
          quantity: 1,
          unit_price_paise: 50_000,
          gst_bps: 0,
          taxable_paise: 50_000,
          cgst_paise: 0,
          sgst_paise: 0,
          line_total_paise: 50_000,
          sort_order: 0,
        },
      ],
      payments: [payment('cash', 10_000)],
      refunds: [],
    },
  ],
};

/** Paints the squares into pixels, as a phone's camera sees them, and reads them. */
function readQr(matrix: readonly (readonly boolean[])[]): string | undefined {
  const [scale, quiet] = [4, 4];
  const side = (matrix.length + quiet * 2) * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  matrix.forEach((row, r) =>
    row.forEach((dark, c) => {
      if (!dark) return;
      for (let dy = 0; dy < scale; dy++) {
        const i = (((r + quiet) * scale + dy) * side + (c + quiet) * scale) * 4;
        for (let dx = 0; dx < scale; dx++) pixels.fill(0, i + dx * 4, i + dx * 4 + 3);
      }
    }),
  );
  return jsQR(pixels, side, side)?.data;
}

describe('billing ui', () => {
  it('shows the LockedFeatureCard when the clinic lacks the dock', async () => {
    const out = await html(
      <DockProvider docks={[ui]} enabled={[]}>
        <DockRoute path="/billing" />
      </DockProvider>,
    );
    expect(out).toContain('Billing and Invoices is not active');
    expect(out).not.toContain('data-dock-page');
  });

  it('links to the fees taken before Billing only when Fee tally is on', async () => {
    const page = (enabled: string[]) =>
      html(
        <DockProvider docks={[ui]} enabled={enabled}>
          <BillingPage initialSummary={SAMPLE_SUMMARY} skipInitialFetch />
        </DockProvider>,
      );
    expect(await page(['billing', 'fee-tally'])).toContain('href="/fee-tally"');
    expect(await page(['billing'])).not.toContain('href="/fee-tally"');
  });

  it('lazy-loads the page when the dock is enabled', async () => {
    const out = await html(
      <DockProvider docks={[ui]} enabled={['billing']}>
        <DockRoute path="/billing" />
      </DockProvider>,
    );
    expect(out).toContain('data-dock-page="billing"');
  });

  it('renders Stitch a6 4-KPI strip, itemized ledger rows, GST line, and zero external CDN refs', async () => {
    const out = await html(
      <DockProvider docks={[ui]} enabled={['billing']}>
        <BillingPage initialSummary={SAMPLE_SUMMARY} skipInitialFetch />
      </DockProvider>,
    );
    expect(out).toContain('data-dock-page="billing"');
    expect(out).toContain('Received');
    expect(out).toContain('Cash + UPI');
    expect(out).toContain('Cash ₹100 paid');
    expect(out).toContain('Close the day');
    expect(out).toContain('₹1,444');
    expect(out).toContain('₹944');
    expect(out).toContain('₹500');
    expect(out).toContain('After ₹100 refunded');
    expect(out).toContain('Test Ramesh Verma');
    expect(out).toContain('OPD Consult + ECG');
    expect(out).toContain('GST ₹144');
    expect(out).toContain('Collect ₹400');
    expect(out).toContain('Export CSV');
    expect(out).toContain('New Invoice');
    expect(out).not.toContain('https://');
    expect(out.replaceAll('http://www.w3.org/2000/svg', '')).not.toContain('http://');
    expect(out).not.toMatch(/\b(?:src|href)="https?:\/\//);
  });

  it('draws UPI codes that read back exactly, for short and long clinic names', () => {
    for (const name of [
      'Arogya+Care',
      'Shri+Ganesh+Multispeciality+Hospital+and+Research+Centre',
    ]) {
      for (const extra of [0, 20, 40, 60]) {
        const uri = `upi://pay?pa=arogyacare%40upi&pn=${name}&am=944.00&cu=INR&tn=INV-${'0'.repeat(extra)}1`;
        expect(readQr(generateQrMatrix(uri))).toBe(uri);
      }
    }
    expect(qrMatrixToSvgPath([[true, false]])).toBe('M0,0h1v1h-1z');
  });

  it('works out the change, and records the bill amount instead of the cash handed over', () => {
    const cash = readPaymentDraft({ ...emptyPaymentDraft('cash'), cashReceived: '500' }, 35_050);
    expect(cash.changePaise).toBe(14_950);
    expect(cash.payments).toEqual([
      { method: 'cash', amount_paise: 35_050, cash_tendered_paise: 50_000 },
    ]);
    const short = readPaymentDraft({ ...emptyPaymentDraft('cash'), cashReceived: '300' }, 35_050);
    expect(short.problem).toBe('The cash received is less than the cash amount');
  });

  it('reads a split, says what stays due, and refuses more than the bill', () => {
    const split = (cash: string, upi: string) => ({
      ...emptyPaymentDraft('split'),
      split: { cash, upi, card: '', other: '' },
    });
    const part = readPaymentDraft(split('300', '100.50'), 50_000);
    expect(part.payments.map((p) => [p.method, p.amount_paise])).toEqual([
      ['cash', 30_000],
      ['upi', 10_050],
    ]);
    expect(part).toMatchObject({ leftPaise: 9_950, problem: null });
    expect(readPaymentDraft(split('300', '201'), 50_000).problem).toBe(
      'This is more than the bill',
    );
    expect(readPaymentDraft(split('abc', ''), 50_000).problem).toContain('Cash amount');
    expect(readPaymentDraft(split('', ''), 50_000).problem).toBe('Type at least one amount');
    expect(readPaymentDraft(emptyPaymentDraft('cash'), 0)).toMatchObject({
      payments: [],
      problem: null,
    });
  });

  it('never shows an error code to staff', () => {
    expect(errorText(new Error('day_closed'), 'x')).toContain('An owner can reopen it');
    expect(errorText(new Error('amount_overflow'), 'x')).toContain('too large');
    expect(errorText(new Error('invalid_body'), 'x')).toContain('Check the bill details');
    expect(errorText(new Error('http_500'), 'Try again.')).toBe('Try again.');
  });

  it('renders ReceiptDialog as TAX INVOICE with GST columns when GST applies and PAYMENT RECEIPT when GST is off', async () => {
    const gstInvoice = SAMPLE_SUMMARY.invoices[0];
    const nonGstInvoice = SAMPLE_SUMMARY.invoices[1];
    expect(gstInvoice).toBeDefined();
    expect(nonGstInvoice).toBeDefined();
    if (!gstInvoice || !nonGstInvoice) return;

    const gstReceipt: BillingReceiptDto = {
      clinic_name: 'Arogya Care',
      clinic_gstin: '27ABCDE1234F1Z5',
      upi_vpa: 'arogyacare@upi',
      upi_payee_name: 'Arogya Care',
      upi_uri: gstInvoice.upi_uri ?? null,
      invoice: gstInvoice,
      line_items: gstInvoice.line_items,
      payments: gstInvoice.payments,
      refunds: [],
    };
    const gstOut = await html(
      <ReceiptDialog receipt={gstReceipt} onShowQr={() => undefined} onClose={() => undefined} />,
    );
    expect(gstOut).toContain('TAX INVOICE');
    expect(gstOut).toContain('GSTIN:');
    expect(gstOut).toContain('27ABCDE1234F1Z5');
    expect(gstOut).toContain('Taxable');
    expect(gstOut).toContain('CGST');
    expect(gstOut).toContain('SGST');
    expect(gstOut).toContain('Rupees Nine Hundred Forty Four Only');

    const plainReceipt: BillingReceiptDto = {
      ...gstReceipt,
      clinic_gstin: null,
      invoice: { ...nonGstInvoice, clinic_gstin: null },
      line_items: nonGstInvoice.line_items,
      payments: nonGstInvoice.payments,
    };
    const plainOut = await html(
      <ReceiptDialog receipt={plainReceipt} onShowQr={() => undefined} onClose={() => undefined} />,
    );
    expect(plainOut).toContain('PAYMENT RECEIPT');
    expect(plainOut).not.toContain('TAX INVOICE');
    expect(plainOut).not.toContain('GSTIN:');
    expect(plainOut).not.toContain('>Taxable<');
  });

  it('renders NewBillDialog with configured 0% GST when enabled and inclusive mode caption', async () => {
    const out = await html(
      <NewBillDialog
        date="2026-12-26"
        defaultGstBps={0}
        gstEnabled
        gstMode="inclusive"
        clinicGstin="27ABCDE1234F1Z5"
        visit={null}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );
    expect(out).toContain('Include GST');
    expect(out).toContain('GST extracted from entered rates');
    expect(out).toContain('Quick add:');
    expect(out).toContain('Print receipt after issuing');
    expect(out).toContain('value="0" selected=""');
  });
});

describe('cash paid out', () => {
  const row = {
    amount_paise: 12_000,
    paid_by: '00000000-0000-4000-8000-00000000u001',
    paid_at: '2026-12-21T09:16:00.000Z',
    cancelled_by: null,
    cancelled_at: null,
    cancel_reason: null,
  };
  const CASH_OUTS = {
    cash_paid_out_paise: 12_000,
    cash_outs: [
      { ...row, id: 'c1', purpose: 'Printer paper' },
      { ...row, id: 'c2', purpose: 'Tea', cancelled_at: row.paid_at, cancel_reason: 'Typed twice' },
    ],
  };

  it('lists entries, keeps cancelled ones, and shows the sum at the cash count', async () => {
    const out = await html(
      <DockProvider docks={[ui]} enabled={['billing']}>
        <BillingPage initialSummary={{ ...SAMPLE_SUMMARY, ...CASH_OUTS }} skipInitialFetch />
      </DockProvider>,
    );
    expect(out).toContain('Printer paper');
    expect(out).toContain(' (cancelled: Typed twice)');
    expect(out).toContain('aria-label="Cancel Printer paper"');
    expect(out).not.toContain('aria-label="Cancel Tea"');
    expect(out).toMatch(/data-testid="cash-paid-out"[^>]*>₹120</);
    // Another day than today: nothing new can be recorded on it.
    expect(out).not.toContain('Record cash paid out');
  });
});

describe('patient ID and multi-doctor billing', () => {
  it('shows patient_code, doctor filter, By doctor breakdown, and receipt ID + doctor', async () => {
    const doc1 = '00000000-0000-4000-8000-00000000d001';
    const doc2 = '00000000-0000-4000-8000-00000000d002';
    const first = SAMPLE_SUMMARY.invoices[0];
    const second = SAMPLE_SUMMARY.invoices[1];
    if (!first || !second) throw new Error('missing sample invoices');
    const summary: BillingSummaryDto = {
      ...SAMPLE_SUMMARY,
      doctors: [
        { id: doc1, name: 'Dr. One', cabin: 'Cabin 1' },
        { id: doc2, name: 'Dr. Two', cabin: 'Cabin 2' },
      ],
      by_doctor: [
        {
          doctor_id: doc1,
          doctor_name: 'Dr. One',
          bill_count: 1,
          billed_paise: 94_400,
          collected_paise: 94_400,
          due_paise: 0,
        },
        {
          doctor_id: doc2,
          doctor_name: 'Dr. Two',
          bill_count: 1,
          billed_paise: 50_000,
          collected_paise: 10_000,
          due_paise: 40_000,
        },
      ],
      invoices: [
        {
          ...first,
          patient_code: 'SHC-0001',
          doctor_id: doc1,
          doctor_name: 'Dr. One',
          doctor_cabin: 'Cabin 1',
        },
        {
          ...second,
          patient_code: 'SHC-0002',
          doctor_id: doc2,
          doctor_name: 'Dr. Two',
          doctor_cabin: 'Cabin 2',
        },
      ],
    };
    const out = await html(
      <DockProvider docks={[ui]} enabled={['billing']}>
        <BillingPage initialSummary={summary} skipInitialFetch />
      </DockProvider>,
    );
    expect(out).toContain('SHC-0001');
    expect(out).toContain('SHC-0002');
    expect(out).toContain('All doctors');
    expect(out).toContain('By doctor');
    expect(out).toContain('Dr. One (Cabin 1)');

    const receipt: BillingReceiptDto = {
      clinic_name: 'Arogya Care',
      clinic_gstin: '27ABCDE1234F1Z5',
      upi_vpa: null,
      upi_payee_name: 'Arogya Care',
      upi_uri: null,
      invoice: {
        ...first,
        patient_code: 'SHC-0001',
        doctor_id: doc1,
        doctor_name: 'Dr. One',
        doctor_cabin: 'Cabin 1',
      },
      line_items: first.line_items,
      payments: first.payments,
      refunds: [],
    };
    const receiptOut = await html(
      <ReceiptDialog receipt={receipt} onShowQr={() => undefined} onClose={() => undefined} />,
    );
    expect(receiptOut).toContain('Patient ID: SHC-0001');
    expect(receiptOut).toContain('Doctor: Dr. One (Cabin 1)');
  });
});
