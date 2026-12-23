import { DockProvider, DockRoute } from '@clinic-os/dock-sdk/react';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { ui } from '../ui';
import { BillingPage } from '../ui/BillingPage';
import { generateQrMatrix, qrMatrixToSvgPath } from '../ui/qr';
import type { BillingSummaryDto } from '../ui/types';

async function html(node: React.ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return new Response(prelude).text();
}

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
  totals: {
    total_paise: 144_400,
    net_paise: 134_400,
    cash_paise: 50_000,
    upi_paise: 94_400,
    card_paise: 0,
    other_paise: 0,
    pending_paise: 50_000,
    refunded_paise: 10_000,
    paid_count: 2,
    due_count: 1,
    invoice_count: 3,
  },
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
      payment_method: 'upi',
      upi_reference: 'UTR123',
      clinic_gstin: '27ABCDE1234F1Z5',
      subtotal_paise: 80_000,
      cgst_paise: 7_200,
      sgst_paise: 7_200,
      total_paise: 94_400,
      paid_paise: 94_400,
      refunded_paise: 0,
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
      status: 'due',
      payment_method: null,
      upi_reference: null,
      clinic_gstin: '27ABCDE1234F1Z5',
      subtotal_paise: 50_000,
      cgst_paise: 0,
      sgst_paise: 0,
      total_paise: 50_000,
      paid_paise: 0,
      refunded_paise: 0,
      remaining_paid_paise: 0,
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
      refunds: [],
    },
  ],
};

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

  it('lazy-loads the page when the dock is enabled', async () => {
    const out = await html(
      <DockProvider docks={[ui]} enabled={['billing']}>
        <DockRoute path="/billing" />
      </DockProvider>,
    );
    expect(out).toContain('data-dock-page="billing"');
  });

  it('renders Stitch a6 4-KPI strip, itemized ledger rows, GST line, and zero external CDN refs', async () => {
    const out = await html(<BillingPage initialSummary={SAMPLE_SUMMARY} skipInitialFetch />);
    expect(out).toContain('data-dock-page="billing"');
    expect(out).toContain('Total Today');
    expect(out).toContain('₹1,444');
    expect(out).toContain('₹944');
    expect(out).toContain('₹500');
    expect(out).toContain('Refunded ₹100');
    expect(out).toContain('Test Ramesh Verma');
    expect(out).toContain('OPD Consult + ECG');
    expect(out).toContain('GST ₹144');
    expect(out).toContain('Collect ₹500');
    expect(out).toContain('Export CSV');
    expect(out).toContain('New Invoice');
    expect(out).not.toContain('https://');
    expect(out.replaceAll('http://www.w3.org/2000/svg', '')).not.toContain('http://');
    expect(out).not.toMatch(/\b(?:src|href)="https?:\/\//);
  });

  it('generates offline QR matrices with valid dimensions and finder patterns', () => {
    const uri = 'upi://pay?pa=arogyacare%40upi&pn=Arogya+Care&am=944.00&cu=INR&tn=INV-0001';
    const matrix = generateQrMatrix(uri);
    expect(matrix.length).toBeGreaterThanOrEqual(21);
    expect((matrix.length - 21) % 4).toBe(0);
    // Top-left finder corners are dark.
    expect(matrix[0]?.[0]).toBe(true);
    expect(matrix[0]?.[6]).toBe(true);
    expect(matrix[6]?.[0]).toBe(true);
    expect(matrix[6]?.[6]).toBe(true);
    expect(matrix[3]?.[3]).toBe(true);
    // Center quiet pixel inside finder ring is light.
    expect(matrix[1]?.[1]).toBe(false);
    // SVG path contains drawable rect commands.
    const path = qrMatrixToSvgPath(matrix);
    expect(path.startsWith('M')).toBe(true);
    expect(path.length).toBeGreaterThan(100);
  });
});
