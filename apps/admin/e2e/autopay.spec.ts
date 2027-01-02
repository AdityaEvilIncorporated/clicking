import { expect, test, type Page } from '@playwright/test';

/* T-113: one clinic's autopay and the switch for real money, with the API stood in for. */

const CLINIC = 'clinic-1';
const ACCOUNT = {
  clinic_id: CLINIC,
  clinic_name: 'Test Clinic Alpha',
  clinic_city: 'Testpur',
  status: 'active',
  billing_period: 'monthly',
  period_paise: 500000,
  next_due_on: '2027-01-05',
  next_due_paise: 500000,
  due_soon: false,
  overdue_paise: 0,
  overdue_since: null,
  credit_paise: 0,
  schedule_from: null,
  unpaid_before_paise: 0,
};
const CURRENT = {
  id: 'autopay-1',
  amount_paise: 500000,
  max_paise: 800000,
  billing_period: 'monthly',
  first_charge_on: '2026-12-05',
  ends_on: null,
  status: 'active',
  paused_by: null,
  approved_at: '2026-12-01T09:00:00Z',
  live: false,
  connected: true,
};
const EMPTY = {
  ok: true,
  connection: 'practice',
  current: null as object | null,
  waiting: null as object | null,
  last_end: null,
  deal: {
    amount_paise: 500000,
    max_paise: 500000,
    billing_period: 'monthly',
    first_charge_on: '2027-01-05',
  },
  charges: [] as object[],
  differences: [] as object[],
};
const charge = (id: string, month: string, status: string, reason: string | null = null) => ({
  id,
  period_from: `${month}-05`,
  period_to: `${month}-28`,
  charge_on: `${month}-05`,
  amount_paise: 500000,
  status,
  reason,
});

const row = (id: string, status: string, more: object = {}) => ({
  id,
  clinic_id: CLINIC,
  clinic_name: 'Test Clinic Alpha',
  status,
  amount_paise: 500000,
  on: '2027-01-01',
  method: null,
  reference: null,
  practice: false,
  started_on: null,
  closed: false,
  ...more,
});
const LIST = {
  ok: true,
  totals: { received_this_month_paise: 1500000, late_paise: 500000, due_soon_paise: 0 },
  payments: [
    row('p1', 'late', { started_on: '2027-01-02', closed: true }),
    row('p2', 'paid', { amount_paise: 1500000, method: 'online', reference: 'pay_TEST1' }),
    row('p3', 'not_finished', { method: 'online' }),
    row('p4', 'paid', { method: 'cash' }),
  ],
};

async function stand(page: Page, autopay: object, overview: object = {}, payments: object[] = []) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  const replies: Record<string, unknown> = {
    '/api/admin/whoami': { ok: true, userId: 'admin-1', twoFactor: true, level: 'super_admin' },
    '/api/admin/requests': { ok: true, requests: [] },
    '/api/admin/payments': { ok: true, clinics: [ACCOUNT] },
    '/api/admin/payments/all': LIST,
    '/api/admin/autopay': {
      ok: true,
      connection: 'practice',
      last_check_on: null,
      differences: [],
      ...overview,
    },
    [`/api/admin/clinics/${CLINIC}/payments`]: { ok: true, account: ACCOUNT, payments },
    [`/api/admin/clinics/${CLINIC}/autopay`]: autopay,
  };
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') {
      sent.push({ method: request.method(), path, body: JSON.parse(request.postData() ?? 'null') });
      return route.fulfill({ json: { ok: true, confirmed: true } });
    }
    const reply = replies[path];
    return reply
      ? route.fulfill({ json: reply })
      : route.fulfill({ status: 404, json: { ok: false, error: 'Not stubbed' } });
  });
  return sent;
}
const openClinic = async (page: Page) => {
  await page.goto('/payments');
  await page.getByRole('button', { name: 'Open payments of Test Clinic Alpha' }).click();
  return page.getByRole('region', { name: 'Autopay' });
};

test('sets up autopay from the deal, and warns above ₹15,000', async ({ page }) => {
  const sent = await stand(page, EMPTY);
  const section = await openClinic(page);
  await expect(section.getByText('Practice only. No money moves.')).toBeVisible();
  await section.getByRole('button', { name: 'Change first' }).click();
  const dialog = page.getByRole('dialog', { name: 'Set up autopay' });
  await expect(dialog.getByLabel('Amount, ₹', { exact: true })).toHaveValue('5000');
  await expect(dialog.getByLabel('First charge')).toHaveValue('2027-01-05');
  await expect(dialog.getByText(/GST/)).toHaveCount(0);

  await dialog.getByLabel('Amount, ₹', { exact: true }).fill('18,000');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect(dialog.getByRole('alert')).toContainText('can’t be less than the amount');
  await dialog.getByLabel('The most per charge, ₹').fill('18000');
  await dialog.getByLabel('How often').selectOption('quarterly');
  await expect(dialog.getByText('₹6,000 every month avoids that.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText('The clinic can now approve these terms')).toBeVisible();
  expect(sent).toEqual([
    {
      method: 'POST',
      path: `/api/admin/clinics/${CLINIC}/autopay`,
      body: {
        amount_paise: 1800000,
        max_paise: 1800000,
        billing_period: 'quarterly',
        first_charge_on: '2027-01-05',
        ends_on: null,
      },
    },
  ]);
});

test('changes, pauses and ends autopay, and says what went wrong', async ({ page }) => {
  const sent = await stand(page, {
    ...EMPTY,
    current: CURRENT,
    waiting: { ...CURRENT, id: 'autopay-2', amount_paise: 900000, max_paise: 900000 },
    charges: [
      charge('c3', '2027-01', 'scheduled'),
      charge('c2', '2026-12', 'failed', 'low_balance'),
      charge('c1', '2026-11', 'paid'),
    ],
    differences: [
      { id: 'd', kind: 'unknown_charge', ours_paise: null, theirs_paise: 12300, found_at: '' },
    ],
  });
  const section = await openClinic(page);
  await expect(section.getByText('Failed: not enough money in the account')).toBeVisible();
  await expect(section.getByText('has a charge of ₹123 that Soma did not make')).toBeVisible();
  await expect(section.getByText('Waiting for the clinic to approve.')).toBeVisible();

  // Within what the clinic approved: no new approval.
  await section.getByRole('button', { name: 'Change' }).click();
  const dialog = page.getByRole('dialog', { name: 'Change autopay' });
  await dialog.getByLabel('Amount, ₹', { exact: true }).fill('7000');
  await dialog.getByRole('button', { name: 'Save amount' }).click();
  await expect(section.getByText('Autopay is now ₹7,000.')).toBeVisible();
  // Above it: the button itself says that the clinic is asked.
  await section.getByRole('button', { name: 'Change' }).click();
  await dialog.getByLabel('Amount, ₹', { exact: true }).fill('8500');
  await expect(dialog.getByRole('button', { name: 'Send for approval' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await section.getByRole('button', { name: 'Pause' }).click();
  await expect(section.getByText('Autopay is paused.')).toBeVisible();
  await section.getByRole('button', { name: 'End autopay' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End autopay' }).click();
  await expect(section.getByText('Ended.')).toBeVisible();
  expect(sent.map((r) => [r.method, r.path.split('/autopay/')[1], r.body])).toEqual([
    ['PUT', 'autopay-1', { amount_paise: 700000 }],
    ['POST', 'autopay-1/status', { action: 'pause' }],
    ['POST', 'autopay-1/status', { action: 'cancel' }],
  ]);

  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('real money needs a clear yes', async ({ page }) => {
  const sent = await stand(page, EMPTY, {
    connection: 'live_off',
    last_check_on: '2026-12-24',
    differences: [{ clinic_id: CLINIC, clinic_name: 'Test Clinic Alpha', count: 1 }],
  });
  await page.goto('/payments');
  await expect(page.getByText('Some payments don’t match the payment company.')).toBeVisible();
  await page.getByRole('button', { name: 'Turn on real money' }).click();
  expect(sent).toEqual([]);
  await page.getByRole('dialog').getByRole('button', { name: 'Turn on real money' }).click();
  await expect
    .poll(() => sent)
    .toEqual([
      { method: 'POST', path: '/api/admin/autopay/live', body: { live: true, confirm: true } },
    ]);
});

const SETUP = {
  environment: 'live',
  webhook_url: 'https://web.example.test/api/public/autopay/webhook',
  webhook: true,
  upi: false,
  upi_high: false,
  tried: 'seen',
};

test('sends the deal’s own terms with one click, also while real money is off', async ({
  page,
}) => {
  const sent = await stand(page, { ...EMPTY, connection: 'live_off' });
  const section = await openClinic(page);
  await expect(
    section.getByText('₹5,000 every month from 5 Jan 2027, at most ₹5,000 per charge.'),
  ).toBeVisible();
  await section.getByRole('button', { name: 'Send for approval' }).press('Enter');
  await expect(
    section.getByText('The clinic sees these terms once real money is on.'),
  ).toBeVisible();
  expect(sent).toEqual([
    {
      method: 'POST',
      path: `/api/admin/clinics/${CLINIC}/autopay`,
      body: { ...EMPTY.deal, ends_on: null, first_only: true },
    },
  ]);
});

test('asks for a new date when the first charge is too near', async ({ page }) => {
  const sent = await stand(page, {
    ...EMPTY,
    connection: 'live',
    waiting: { ...CURRENT, id: 'autopay-2', status: 'awaiting_approval', offer: 'late' },
  });
  const section = await openClinic(page);
  await expect(section.getByText('The first charge date is too near.')).toBeVisible();
  await section.getByRole('button', { name: 'Choose a new date' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('The most per charge, ₹')).toHaveValue('8000');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect
    .poll(() => sent.map((r) => r.body))
    .toMatchObject([{ amount_paise: 500000, max_paise: 800000, first_charge_on: '2027-01-05' }]);
});

test('the set-up list copies the address, ticks a step and fits a phone', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const sent = await stand(page, EMPTY, {
    connection: 'live_off',
    keys_state: 'ok',
    late: [{ clinic_id: CLINIC, clinic_name: 'Test Clinic Alpha' }],
    setup: SETUP,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/payments');
  const list = page.getByRole('list', { name: 'Payment set-up' });
  await expect(list.getByRole('listitem')).toHaveCount(5);
  await expect(list.getByText('Soma saw a test charge go through.')).toBeVisible();
  await expect(page.getByText('Choose a new first charge date.')).toBeVisible();
  await list.getByRole('button', { name: 'Copy' }).click();
  await expect(list.getByText('Copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(SETUP.webhook_url);
  await list.getByRole('button', { name: /^Mark as done: UPI Autopay/ }).press('Enter');
  await expect
    .poll(() => sent)
    .toEqual([
      { method: 'PUT', path: '/api/admin/autopay/setup', body: { step: 'upi', done: true } },
    ]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.getByRole('button', { name: 'Turn on real money' }).click();
  // UPI Autopay can come later: nothing else is missing.
  await expect(page.getByText(/^Not done yet:/)).toHaveCount(0);
});

for (const [name, overview, words] of [
  ['no keys', { connection: 'none' }, 'No payment company is connected.'],
  [
    'refused keys',
    { connection: 'live', keys_state: 'refused' },
    'Razorpay refuses the saved keys.',
  ],
  ['no answer', { connection: 'live', keys_state: 'unreachable' }, 'Razorpay can’t be reached.'],
  [
    'test keys with real data',
    { connection: 'test_with_real', keys_state: 'ok' },
    'only for testing',
  ],
] as const) {
  test(`says so: ${name}`, async ({ page }) => {
    await stand(page, EMPTY, overview);
    await page.goto('/payments');
    await expect(page.getByText(words)).toBeVisible();
  });
}

test('shows where each bill stands and emails one again', async ({ page }) => {
  const payment = (id: string, bill: object | null) => ({
    id,
    amount_paise: 500000,
    paid_on: '2026-12-30',
    method: 'upi',
    reference: null,
    note: null,
    reverses_id: null,
    reversed: false,
    bill: bill && {
      number: `SOMA/26-27/000${id}`,
      mail: null,
      mail_tries: 0,
      mailed_at: null,
      no_details: false,
      ...bill,
    },
  });
  const sent = await stand(page, EMPTY, {}, [
    payment('4', { no_details: true, mail: 'bill' }),
    payment('3', { mail: 'bill' }),
    payment('2', { mailed_at: '2026-12-30T19:00:00Z' }),
    payment('1', {}),
  ]);
  await openClinic(page);
  await expect(page.getByText('Bills are waiting for AnAtom’s details.')).toBeVisible();
  await expect(page.getByText('Going out by email')).toBeVisible();
  await expect(page.getByText('Not emailed')).toBeVisible();
  // 19:00 UTC is the next day in India.
  await expect(page.getByText('Emailed on 31 Dec 2026')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Email bill/ })).toHaveCount(2);
  await page.getByRole('button', { name: 'Email bill SOMA/26-27/0002' }).click();
  await expect(page.getByText('Bill SOMA/26-27/0002 goes out by email')).toBeVisible();
  expect(sent).toEqual([
    { method: 'POST', path: `/api/admin/clinics/${CLINIC}/payments/2/bill-email`, body: {} },
  ]);
});

test('lists every payment of every clinic, and whether it is paid', async ({ page }) => {
  await stand(page, EMPTY);
  await page.goto('/payments');
  const list = page.getByRole('region', { name: 'Every payment' });
  await expect(list.getByRole('row')).toHaveCount(5);
  await expect(list.getByText('Received this month')).toBeVisible();
  await list.getByRole('radio', { name: 'Not paid (2)' }).click();
  await expect(list.getByRole('row')).toHaveCount(3);
  await expect(list.getByText('Payment page opened on 2 Jan 2027, no money came in')).toBeVisible();
  await expect(list.getByText('Soma is closed until this is paid')).toBeVisible();
  await expect(list.getByText('pay_TEST1')).toHaveCount(0);
  await list.getByRole('radio', { name: 'Paid (2)', exact: true }).click();
  await expect(list.getByText('pay_TEST1')).toBeVisible();
  if (process.env.SHOT) {
    await list.getByRole('radio', { name: 'All (4)' }).click();
    await page.waitForTimeout(700);
    await page.screenshot({ path: process.env.SHOT });
  }
  await list.getByRole('button', { name: 'Test Clinic Alpha' }).first().click();
  await expect(page).toHaveURL(/\/payments\/clinic-1$/);
});
