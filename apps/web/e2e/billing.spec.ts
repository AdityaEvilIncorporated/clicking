import { expect, test } from '@playwright/test';

/* T-097: split and part payment, change to give back, and the cash day close, with /api mocked. */

const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const PATIENT = { id: '00000000-0000-4000-8000-0000000000a1', name: 'Test Ramesh Verma' };
const METHODS = ['cash', 'upi', 'card', 'other'] as const;
type Method = (typeof METHODS)[number];

interface Payment {
  method: Method;
  amount_paise: number;
  cash_tendered_paise?: number;
}

test('billing: split a bill between cash and UPI, collect the rest, then close and reopen the day', async ({
  page,
}, testInfo) => {
  const TOTAL = 50_000;
  const payments: Payment[] = [];
  const posted: { path: string; body: Record<string, unknown> }[] = [];
  let dayClose: Record<string, unknown> | null = null;

  const summary = () => {
    const bucket = (methods: readonly Method[]) => {
      const received = payments
        .filter((p) => methods.includes(p.method))
        .reduce((n, p) => n + p.amount_paise, 0);
      return { received_paise: received, refunded_paise: 0, net_paise: received };
    };
    const paid = bucket(METHODS).received_paise;
    return {
      ok: true,
      date: today,
      clinic_name: 'Test Clinic',
      config: {
        clinic_gstin: '',
        default_gst_bps: 0,
        upi_vpa: 'test@upi',
        upi_payee_name: 'Test Clinic',
        invoice_prefix: 'INV',
        allow_refunds: true,
      },
      totals: {
        ...Object.fromEntries(METHODS.map((m) => [m, bucket([m])])),
        all: bucket(METHODS),
      },
      outstanding_paise: TOTAL - paid,
      day_payments: [],
      day_refunds: [],
      day_close: dayClose,
      can_reopen_day: true,
      invoices: [
        {
          id: '00000000-0000-4000-8000-0000000000b1',
          clinic_id: '00000000-0000-4000-8000-0000000000c1',
          encounter_id: null,
          patient_id: PATIENT.id,
          patient_name: PATIENT.name,
          patient_phone: '+919820100001',
          token_number: 4,
          invoice_number: 'INV-1',
          invoice_date: today,
          seq_number: 1,
          status: paid === 0 ? 'due' : paid < TOTAL ? 'part_paid' : 'paid',
          clinic_gstin: null,
          subtotal_paise: TOTAL,
          cgst_paise: 0,
          sgst_paise: 0,
          total_paise: TOTAL,
          paid_paise: paid,
          refunded_paise: 0,
          due_paise: TOTAL - paid,
          remaining_paid_paise: paid,
          note: null,
          issued_at: new Date().toISOString(),
          paid_at: null,
          upi_uri: null,
          line_items: [],
          payments: payments.map((p, i) => ({
            ...p,
            id: `p${i}`,
            received_on: today,
            reference: null,
          })),
          refunds: [],
        },
      ],
    };
  };

  await page.route('**/api/d/billing/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/d/billing', '');
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      posted.push({ path, body });
      if (path.endsWith('/payments')) payments.push(...(body.payments as Payment[]));
      if (path === '/day-close') {
        const expected = (body.opening_cash_paise as number) + (body.seen_net_cash_paise as number);
        dayClose = {
          ...body,
          id: 'c1',
          expected_cash_paise: expected,
          difference_paise: (body.counted_cash_paise as number) - expected,
        };
      }
      if (path === '/day-close/reopen') dayClose = null;
      return route.fulfill({ status: 201, json: { ok: true } });
    }
    return route.fulfill({ json: summary() });
  });

  await page.goto('/billing?docks=billing');
  await page.getByRole('button', { name: 'Collect ₹500' }).click();
  const dialog = page.getByRole('dialog');

  // Cash is the whole bill unless split. Too little cash can't be saved.
  await dialog.getByLabel('Cash received (₹)').fill('400');
  await expect(dialog.getByRole('button', { name: 'Save payment' })).toBeDisabled();

  await dialog.getByRole('button', { name: 'Split' }).click();
  await dialog.getByLabel('Cash (₹)', { exact: true }).fill('300');
  await dialog.getByLabel('UPI (₹)').fill('150');
  await dialog.getByLabel('Cash received (₹)').fill('500');
  await expect(dialog.getByTestId('change-due')).toHaveText('Give back ₹200');
  await expect(dialog.getByText('₹50 will stay due')).toBeVisible();
  await testInfo.attach('split', { body: await page.screenshot(), contentType: 'image/png' });
  await dialog.getByRole('button', { name: 'Save payment' }).click();

  expect(posted[0]?.body).toEqual({
    expected_due_paise: 50_000,
    payments: [
      { method: 'cash', amount_paise: 30_000, cash_tendered_paise: 50_000 },
      { method: 'upi', amount_paise: 15_000 },
    ],
  });
  await expect(page.getByTestId('billing-cash')).toHaveText('₹300');
  await expect(page.getByTestId('billing-upi')).toHaveText('₹150');
  await expect(page.getByTestId('billing-pending')).toHaveText('₹50');

  await page.getByRole('button', { name: 'Collect ₹50' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Card' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Save payment' }).click();
  await expect(page.getByText('Cash + UPI + Card')).toBeVisible();
  await expect(page.getByTestId('day-all')).toContainText('₹500');

  const closeDay = page.getByRole('button', { name: 'Close day' });
  await page.getByLabel('Opening cash (₹)').fill('1000');
  await page.getByLabel('Counted cash (₹)').fill('1290');
  await expect(page.getByTestId('expected-cash')).toHaveText('₹1,300');
  await expect(page.getByTestId('cash-difference')).toHaveText('-₹10');
  await expect(closeDay).toBeDisabled();
  await page.getByLabel('Why does it differ?').fill('Gave ₹10 extra');
  await testInfo.attach('day-close', {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  });
  await closeDay.click();
  await expect(page.getByTestId('closed-difference')).toHaveText('-₹10');

  await page.getByLabel('Reason to reopen').fill('Found the ₹10');
  await page.getByRole('button', { name: 'Reopen day' }).click();
  await expect(closeDay).toBeVisible();
});
