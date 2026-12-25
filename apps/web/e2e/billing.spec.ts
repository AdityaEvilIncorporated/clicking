import { expect, test } from './signed-in';
import { calculateDayTotals } from '../../../docks/billing/api/schemas';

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
  const dialog = page.getByRole('region', { name: 'Chosen bill' });

  // Cash is the whole bill unless split. Too little cash can't be saved.
  await dialog.getByLabel('Cash received (₹)').fill('400');
  await expect(dialog.getByRole('button', { name: /^Take / })).toBeDisabled();

  await dialog.getByRole('radio', { name: 'Split' }).click();
  await dialog.getByLabel('Cash (₹)', { exact: true }).fill('300');
  await dialog.getByLabel('UPI (₹)').fill('150');
  await dialog.getByLabel('Cash received (₹)').fill('500');
  await expect(dialog.getByTestId('change-due')).toHaveText('Give back ₹200');
  await expect(dialog.getByText('₹50 will stay due')).toBeVisible();
  await testInfo.attach('split', { body: await page.screenshot(), contentType: 'image/png' });
  await dialog.getByRole('button', { name: 'Take ₹450' }).click();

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
  await dialog.getByRole('radio', { name: 'Card' }).click();
  await dialog.getByRole('button', { name: 'Take ₹50 by card' }).click();
  await expect(page.getByText('Cash + UPI + Card').first()).toBeVisible();
  await expect(page.getByTestId('billing-card')).toHaveText('₹50');
  await page.getByRole('radio', { name: 'Cash drawer' }).click();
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

/* T-103: the columns, totals and drawer show the same figures as the API, worked out by the same
   function the API uses (calculateDayTotals), with split, part paid and refunded bills. */
const bill = (
  n: number,
  name: string,
  total: number,
  paid: [Method, number][],
  back: [Method, number][] = [],
) => {
  const id = `00000000-0000-4000-8000-0000000000d${n}`;
  const paidPaise = paid.reduce((s, p) => s + p[1], 0);
  const backPaise = back.reduce((s, p) => s + p[1], 0);
  return {
    id,
    clinic_id: '00000000-0000-4000-8000-0000000000c1',
    encounter_id: null,
    patient_id: PATIENT.id,
    patient_name: name,
    patient_phone: '+919820100001',
    token_number: n,
    invoice_number: `INV-${n}`,
    invoice_date: today,
    seq_number: n,
    status: backPaise ? 'partially_refunded' : paidPaise < total ? 'part_paid' : 'paid',
    clinic_gstin: null,
    subtotal_paise: total,
    cgst_paise: 0,
    sgst_paise: 0,
    total_paise: total,
    paid_paise: paidPaise,
    refunded_paise: backPaise,
    due_paise: total - paidPaise,
    remaining_paid_paise: paidPaise - backPaise,
    note: null,
    issued_at: new Date().toISOString(),
    paid_at: null,
    upi_uri: null,
    line_items: [
      {
        id: `l${n}`,
        invoice_id: id,
        category: 'consultation',
        description: 'Consultation',
        quantity: 1,
        unit_price_paise: total,
        gst_bps: 0,
        taxable_paise: total,
        cgst_paise: 0,
        sgst_paise: 0,
        line_total_paise: total,
        sort_order: 0,
      },
    ],
    payments: paid.map(([method, amount_paise], i) => ({
      id: `p${n}-${i}`,
      invoice_id: id,
      method,
      amount_paise,
      cash_tendered_paise: null,
      reference: null,
      received_on: today,
    })),
    refunds: back.map(([method, amount_paise], i) => ({
      id: `r${n}-${i}`,
      invoice_id: id,
      method,
      amount_paise,
      reason: 'Test refund',
      reference: null,
      refunded_on: today,
    })),
  };
};

test('billing: columns, totals and drawer add up, at desk, tablet, phone and 200% zoom', async ({
  page,
}, testInfo) => {
  const invoices = [
    bill(1, 'Test Meena Devi', 80_000, [
      ['cash', 50_000],
      ['upi', 30_000],
    ]),
    bill(2, 'Test Vikram Rao', 50_000, [['cash', 20_000]]),
    bill(3, 'Test Kavita Joshi', 70_000, [['card', 70_000]], [['card', 10_000]]),
    bill(4, 'Test Arjun Mehta', 50_000, [['cash', 50_000]], [['cash', 5_000]]),
  ];
  const ref = (i: (typeof invoices)[number]) => ({
    invoice_number: i.invoice_number,
    invoice_date: i.invoice_date,
    patient_name: i.patient_name,
  });
  const dayPayments = invoices.flatMap((i) => i.payments.map((p) => ({ ...p, ...ref(i) })));
  const dayRefunds = invoices.flatMap((i) => i.refunds.map((r) => ({ ...r, ...ref(i) })));
  const totals = calculateDayTotals(dayPayments, dayRefunds);
  const due = invoices.reduce((s, i) => s + i.due_paise, 0);
  const paidOut = 15_000;
  let closeBody: Record<string, number> | null = null;

  await page.route('**/api/d/billing/**', async (route) => {
    if (route.request().method() === 'POST') {
      closeBody = route.request().postDataJSON() as Record<string, number>;
      return route.fulfill({ status: 201, json: { ok: true } });
    }
    // No receipt from the server: the page draws it from the bill it already has.
    if (route.request().url().includes('/receipt')) return route.fulfill({ status: 500, json: {} });
    if (route.request().url().includes('/patients')) {
      return route.fulfill({
        json: {
          ok: true,
          patients: [{ id: PATIENT.id, full_name: PATIENT.name, phone: '+919820100001' }],
        },
      });
    }
    return route.fulfill({
      json: {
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
        totals,
        outstanding_paise: due,
        day_payments: dayPayments,
        day_refunds: dayRefunds,
        cash_outs: [
          {
            id: 'o1',
            amount_paise: paidOut,
            purpose: 'Printer paper',
            paid_by: 'u1',
            paid_at: new Date().toISOString(),
            cancelled_by: null,
            cancelled_at: null,
            cancel_reason: null,
          },
        ],
        cash_paid_out_paise: paidOut,
        day_close: null,
        can_reopen_day: false,
        invoices,
      },
    });
  });

  const shot = async (name: string) =>
    testInfo.attach(name, {
      body: await page.screenshot({
        fullPage: true,
        ...(process.env.SHOTS ? { path: `${process.env.SHOTS}/${name}.png` } : {}),
      }),
      contentType: 'image/png',
    });
  const noSidewaysScroll = async () =>
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/billing?docks=billing');

  // Cash 500+200+450, UPI 300, card 700-100, due 300.
  await expect(page.getByTestId('bills-total')).toHaveText('₹2,500');
  await expect(page.getByTestId('bills-cash')).toHaveText('₹1,150');
  await expect(page.getByTestId('bills-not-cash')).toHaveText('₹900');
  await expect(page.getByTestId('billing-pending')).toHaveText('₹300');
  await expect(page.getByTestId('billing-total')).toHaveText('₹2,050');
  await expect(page.getByTestId('billing-cash')).toHaveText('₹1,150');
  await expect(page.getByTestId('billing-upi')).toHaveText('₹300');
  await expect(page.getByTestId('billing-card')).toHaveText('₹600');
  await expect(page.getByRole('row', { name: /Test Meena Devi/ })).toContainText('₹500₹300');
  // The drawer is the other view: nothing of it shows under the bills.
  await expect(page.getByRole('heading', { name: 'Cash paid out' })).toBeHidden();
  await expect(page.getByTestId('day-cash')).toBeHidden();
  await shot('bills-desk');

  // The keyboard reaches a bill and the focus moves to it.
  await page.getByRole('button', { name: 'Collect ₹300' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Test Vikram Rao' })).toBeFocused();
  await shot('collect-desk');

  await page.getByRole('button', { name: 'Receipt for INV-2' }).click();
  await expect(page.getByRole('dialog')).toContainText('Still due');
  await shot('receipt');
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('heading', { name: 'Billing,' })).toBeHidden();
  await shot('receipt-print');
  await page.emulateMedia({ media: 'screen' });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('button', { name: 'New Invoice' }).click();
  await shot('new-bill');
  await page.keyboard.press('Escape');

  await page.getByRole('radio', { name: 'Cash drawer' }).click();
  await expect(page.getByTestId('day-cash')).toContainText('₹1,200₹50₹1,150');
  await expect(page.getByTestId('day-all')).toContainText('₹2,200₹150₹2,050');
  await page.getByLabel('Opening cash (₹)').fill('2000');
  // 2,000 + 1,150 cash - 150 paid out.
  await expect(page.getByTestId('expected-cash')).toHaveText('₹3,000');
  await page.getByLabel('Counted cash (₹)').fill('3000');
  await shot('drawer-desk');
  await noSidewaysScroll();
  await page.getByRole('button', { name: 'Close day' }).click();
  await expect.poll(() => closeBody?.seen_net_cash_paise).toBe(100_000);

  // 683 px is 200% zoom on a 1366 px screen.
  for (const [name, width, height] of [
    ['tablet', 820, 1180],
    ['zoom200', 683, 384],
    ['phone', 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await noSidewaysScroll();
    await shot(`drawer-${name}`);
    await page.getByRole('radio', { name: 'Bills' }).click();
    await noSidewaysScroll();
    await shot(`bills-${name}`);
    await page.getByRole('radio', { name: 'Cash drawer' }).click();
  }
});

test('billing: a new bill has no patient chosen, and a slow answer never replaces the day on screen', async ({
  page,
}) => {
  const other = '2026-01-05';
  const config = {
    clinic_gstin: '',
    default_gst_bps: 0,
    upi_vpa: '',
    upi_payee_name: '',
    invoice_prefix: 'INV',
    allow_refunds: true,
  };
  let posted = 0;
  const searches: unknown[] = [];
  let answerToday = () => {};
  const held = new Promise<void>((done) => {
    answerToday = done;
  });
  let todayAnswered = false;
  await page.route('**/api/d/billing/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/patients/search')) {
      searches.push(route.request().postDataJSON());
      expect(url.search).toBe('');
      return route.fulfill({
        json: {
          ok: true,
          patients: [{ id: PATIENT.id, full_name: PATIENT.name, phone: '+919820100001' }],
        },
      });
    }
    if (route.request().method() === 'POST') {
      posted += 1;
      return route.fulfill({ status: 201, json: { ok: true } });
    }
    const date = url.searchParams.get('date');
    if (date === today) await held;
    const invoices =
      date === today
        ? [bill(1, 'Test Slow Today', 80_000, [['cash', 80_000]])]
        : [bill(2, 'Test Other Day', 50_000, [['cash', 50_000]])];
    await route.fulfill({
      json: {
        ok: true,
        date,
        clinic_name: 'Test Clinic',
        config,
        totals: calculateDayTotals([], []),
        outstanding_paise: 0,
        day_payments: [],
        day_refunds: [],
        day_close: null,
        can_reopen_day: false,
        invoices,
      },
    });
    if (date === today) todayAnswered = true;
  });

  await page.goto('/billing?docks=billing');
  await page.getByLabel('Invoice date').fill(other);
  await expect(page.getByText('Test Other Day')).toBeVisible();
  answerToday();
  await expect.poll(() => todayAnswered).toBe(true);
  await page.waitForTimeout(300);
  await expect(page.getByText('Test Other Day')).toBeVisible();
  await expect(page.getByText('Test Slow Today')).toHaveCount(0);

  await page.getByRole('button', { name: 'New Invoice' }).click();
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: /^Issue / }).click();
  await expect(page.getByText('Please select a patient')).toBeVisible();
  expect(posted).toBe(0);
  await dialog.getByLabel("Patient's name or phone").fill('98201');
  await dialog.getByRole('radio', { name: new RegExp(PATIENT.name) }).click();
  await expect(dialog.getByText(PATIENT.name)).toBeVisible();
  expect(searches).toEqual([{ q: '98201' }]);
  // No amount is filled in for them either.
  await page.getByRole('button', { name: /^Issue / }).click();
  await expect(page.getByText(/valid description, quantity, and amount/)).toBeVisible();
  expect(posted).toBe(0);
  await dialog.getByLabel('Rate (₹)').fill('500');
  await page.getByRole('button', { name: /^Issue / }).click();
  await expect.poll(() => posted).toBe(1);
});

test('billing: a failed load says so and offers to try again', async ({ page }) => {
  await page.route('**/api/d/billing/**', (route) => route.fulfill({ status: 500, json: {} }));
  await page.goto('/billing?docks=billing');
  await expect(page.getByRole('alert')).toContainText('The bills could not be loaded');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(page.getByTestId('billing-total')).toHaveCount(0);
});

test('billing: a visit without a bill gets one, and the owner writes off what is due (T-142)', async ({
  page,
}, testInfo) => {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  let writtenOff = false;
  const visit = '00000000-0000-4000-8000-0000000000e7';
  await page.route('**/api/d/billing/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/d/billing', '');
    if (route.request().method() === 'POST') {
      sent.push({ path, body: route.request().postDataJSON() as Record<string, unknown> });
      if (path.endsWith('/write-off')) writtenOff = true;
      return route.fulfill({ status: 201, json: { ok: true } });
    }
    const due = bill(1, 'Test Meena Devi', 50_000, [['cash', 20_000]]);
    await route.fulfill({
      json: {
        ok: true,
        date: today,
        clinic_name: 'Test Clinic',
        config: {
          clinic_gstin: '',
          default_gst_bps: 0,
          upi_vpa: '',
          upi_payee_name: '',
          invoice_prefix: 'INV',
          allow_refunds: true,
        },
        totals: calculateDayTotals([{ method: 'cash', amount_paise: 20_000 }], []),
        outstanding_paise: writtenOff ? 0 : 30_000,
        day_payments: [],
        day_refunds: [],
        day_close: null,
        can_reopen_day: true,
        can_write_off: true,
        invoices: [
          writtenOff
            ? { ...due, status: 'written_off', due_paise: 0, write_off_reason: 'Test reason' }
            : due,
        ],
        unbilled_visits: [
          {
            encounter_id: visit,
            patient_id: PATIENT.id,
            patient_name: 'Test Kabir Joshi',
            token_number: 7,
          },
        ],
        earlier_due: [{ date: '2026-01-05', bills: 2, due_paise: 100_000 }],
        earlier_unbilled: [{ date: '2026-01-04', visits: 3 }],
      },
    });
  });

  await page.goto('/billing?docks=billing');
  await expect(page.getByText('Still due from earlier days, ₹1,000')).toBeVisible();
  await expect(page.getByRole('button', { name: '4 Jan, 3 visits' })).toBeVisible();
  await testInfo.attach('due', { body: await page.screenshot(), contentType: 'image/png' });

  await page.getByRole('button', { name: 'Make a bill for Test Kabir Joshi' }).click();
  await page.getByLabel('Rate (₹)').fill('500');
  await page.getByRole('radio', { name: 'Leave due' }).click();
  await page.getByRole('button', { name: 'Issue ₹500' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(sent[0]?.body).toMatchObject({
    encounter_id: visit,
    patient_id: PATIENT.id,
    payments: [],
  });

  await page.getByRole('button', { name: 'Collect ₹300' }).click();
  await page.getByRole('button', { name: /^Write off INV/ }).click();
  await page.getByRole('button', { name: 'Write off', exact: true }).click();
  await expect(page.getByText('Write a reason')).toBeVisible();
  await page.getByLabel('Reason').fill('Test reason');
  await page.getByRole('button', { name: 'Write off', exact: true }).click();
  await expect(page.getByTestId('bills-written-off')).toHaveText('₹300');
  await expect(page.getByTestId('billing-pending')).toHaveText('₹0');
  expect(sent[1]).toMatchObject({
    path: expect.stringMatching(/write-off$/),
    body: { reason: 'Test reason', expected_due_paise: 30_000 },
  });
});
