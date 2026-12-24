import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { FeeTallyPage } from '../ui/FeeTallyPage';
import { FeeTallyLocked } from '../ui/Locked';
import type { DaySummaryDto } from '../ui/types';

async function html(node: React.ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return new Response(prelude).text();
}

const SAMPLE_SUMMARY: DaySummaryDto = {
  ok: true,
  date: '2026-12-20',
  default_fee_paise: 50_000,
  totals: {
    total_paise: 130_000,
    cash_paise: 50_000,
    upi_paise: 80_000,
    pending_paise: 50_000,
    paid_count: 2,
    cash_count: 1,
    upi_count: 1,
    unpaid_count: 1,
  },
  entries: [
    {
      entry_id: '00000000-0000-4000-8000-00000000f001',
      encounter_id: '00000000-0000-4000-8000-00000000e001',
      patient_id: '00000000-0000-4000-8000-00000000p001',
      patient_name: 'Test Aarav Sharma',
      patient_phone: '+919820100001',
      token_number: 1,
      fee_status: 'upi',
      amount_paise: 80_000,
      upi_reference: 'UPI-8891',
      receipt_number: 'FT-20261220-E001',
      note: null,
      recorded_at: '2026-12-20T09:15:00.000Z',
      closed_at: null,
    },
    {
      entry_id: '00000000-0000-4000-8000-00000000f002',
      encounter_id: '00000000-0000-4000-8000-00000000e002',
      patient_id: '00000000-0000-4000-8000-00000000p002',
      patient_name: 'Test Meera Nair',
      patient_phone: '+919820100002',
      token_number: 2,
      fee_status: 'cash',
      amount_paise: 50_000,
      upi_reference: null,
      receipt_number: 'FT-20261220-E002',
      note: null,
      recorded_at: '2026-12-20T09:30:00.000Z',
      closed_at: null,
    },
  ],
  unpaid: [
    {
      encounter_id: '00000000-0000-4000-8000-00000000e003',
      patient_id: '00000000-0000-4000-8000-00000000p003',
      patient_name: 'Test Kabir Verma',
      patient_phone: '+919820100003',
      token_number: 3,
      encounter_status: 'waiting',
      expected_amount_paise: 50_000,
      note: null,
      created_at: '2026-12-20T09:45:00.000Z',
    },
  ],
  day_closed: false,
  closed_at: null,
  day_close: null,
  can_reopen_day: false,
  billing_active: false,
};

describe('fee-tally UI', () => {
  it('renders totals by mode, unpaid visits, ledger entries, and print summary', async () => {
    const out = await html(<FeeTallyPage initialSummary={SAMPLE_SUMMARY} skipInitialFetch />);
    expect(out).toContain('data-dock-page="fee-tally"');
    expect(out).toContain('₹1,300');
    expect(out).toContain('₹500');
    expect(out).toContain('₹800');
    expect(out).toContain('Test Aarav Sharma');
    expect(out).toContain('Test Kabir Verma');
    expect(out).toContain('Print Summary');
    expect(out).toContain('Close Day');
  });

  it('renders the locked state card', async () => {
    const out = await html(<FeeTallyLocked dockId="fee-tally" />);
    expect(out).toContain('Fee Tally is not active');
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
      <FeeTallyPage initialSummary={{ ...SAMPLE_SUMMARY, ...CASH_OUTS }} skipInitialFetch />,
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
