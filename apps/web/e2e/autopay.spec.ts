import { expect, test, type Page } from '@playwright/test';

/* T-113: the clinic owner approves autopay, sees the next charge and stops it. API stood in for. */

const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';
const TERMS = {
  id: '00000000-0000-4000-8000-0000000000b1',
  status: 'awaiting_approval',
  paused_by: null,
  amount_paise: 500000,
  max_paise: 800000,
  billing_period: 'monthly',
  first_charge_on: '2027-01-05',
  ends_on: null,
  practice: false,
};
const NOTHING = {
  ok: true,
  current: null as object | null,
  waiting: null as object | null,
  stopped_by: null as string | null,
  upcoming: null as object | null,
  next_on: null as string | null,
  charges: [] as object[],
};

async function stand(page: Page, role: 'owner' | 'doctor', autopay: { now: object }) {
  const sent: { path: string; body: unknown }[] = [];
  let reads = 0;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    // The dev server's own source files also have /api/ in their path.
    if (!path.startsWith('/api/')) return route.fallback();
    const json = (body: object, status = 200) => route.fulfill({ status, json: body });
    if (path === '/api/me') {
      return json({
        ok: true,
        user: {
          id: '00000000-0000-4000-8000-0000000001a1',
          email: 'owner.a@example.test',
          full_name: 'Test Owner',
          is_super_admin: false,
          two_factor_enabled: false,
        },
        memberships: [
          {
            clinic_id: CLINIC_ID,
            clinic_name: 'Test Clinic Alpha',
            clinic_slug: 'test-clinic-alpha',
            city: 'Testpur',
            role,
          },
        ],
        activeClinicId: CLINIC_ID,
        activeRole: role,
      });
    }
    if (path === '/api/owner/docks-plan') {
      return json({
        ok: true,
        role,
        subscription: null,
        meters: [],
        docks: [],
        requests: [],
      });
    }
    if (path === '/api/owner/overview') {
      return json({
        ok: true,
        role,
        clinic: { id: CLINIC_ID, name: 'Test Clinic Alpha', city: 'Testpur', state: null },
        patients_seen: 0,
        patients_seen_delta_pct: null,
        total_collections_paise: 0,
        upi_pct: 0,
        cash_pct: 0,
        fee_tally_available: false,
        avg_wait_minutes: 0,
        scribe_consults: 0,
        scribe_adoption_pct: 0,
        daily_volume: [],
        top_diagnoses: [],
        digest_enabled: false,
      });
    }
    if (path === '/api/owner/autopay') {
      reads += 1;
      return json(autopay.now);
    }
    if (path === '/api/owner/autopay/checkout') {
      return route.fulfill({ contentType: 'text/html', body: '<p>Payment company</p>' });
    }
    if (request.method() === 'POST' && path.startsWith('/api/owner/autopay/')) {
      sent.push({ path, body: request.postDataJSON() });
      return json({ ok: true, confirmed: true, checkout: '/api/owner/autopay/checkout#sandbox.x' });
    }
    return json({ ok: false, error: 'Not stubbed' }, 404);
  });
  return { sent, reads: () => reads };
}

test('shows the exact terms and goes to the payment company to approve', async ({ page }) => {
  const { sent } = await stand(page, 'owner', { now: { ...NOTHING, waiting: TERMS } });
  await page.goto('/docks');
  const section = page.getByRole('region', { name: 'Autopay' });
  for (const text of ['₹5,000 every month', '₹8,000', '5 Jan 2027', 'When you stop it']) {
    await expect(section.getByText(text, { exact: true })).toBeVisible();
  }
  await expect(section.getByText('Nothing is charged before you approve.')).toBeVisible();
  await expect(section.getByText(/GST/)).toHaveCount(0);

  await section.getByRole('button', { name: 'Approve in UPI app' }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve autopay' });
  await dialog.getByLabel(/Your mobile number/).fill('12345');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByRole('alert')).toContainText('10-digit');
  expect(sent).toEqual([]);
  await dialog.getByLabel(/Your mobile number/).fill('+91 90000 00000');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Payment company', { exact: true })).toBeVisible();
  expect(sent).toEqual([
    { path: '/api/owner/autopay/approve', body: { autopay_id: TERMS.id, phone: '9000000000' } },
  ]);
});

test('shows the coming charge with its reason, and stops autopay', async ({ page }) => {
  const autopay = {
    now: {
      ...NOTHING,
      current: { ...TERMS, status: 'active' },
      upcoming: { charge_on: '2027-01-05', amount_paise: 450000, period_from: '2027-01-05' },
      charges: [{ id: 'c', charge_on: '2026-12-05', amount_paise: 500000, status: 'failed' }],
    } as object,
  };
  const { sent } = await stand(page, 'owner', autopay);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/docks');
  const section = page.getByRole('region', { name: 'Autopay' });
  await expect(
    section.getByText('₹4,500 is charged on 5 Jan 2027 for Soma, for the period from 5 Jan 2027.'),
  ).toBeVisible();
  await expect(section.getByText('The last charge did not go through.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  await section.getByRole('button', { name: 'Stop autopay' }).click();
  autopay.now = { ...NOTHING, stopped_by: 'clinic' };
  await page.getByRole('dialog').getByRole('button', { name: 'Stop autopay' }).click();
  await expect(section.getByText('Autopay is off. Nothing more is charged.')).toBeVisible();
  expect(sent.map((r) => r.path)).toEqual(['/api/owner/autopay/stop']);
});

test('says nothing to a clinic without autopay, and does not ask for other staff', async ({
  page,
}) => {
  await stand(page, 'owner', { now: NOTHING });
  await page.goto('/docks');
  await expect(page.getByRole('heading', { name: 'Your requests' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Autopay' })).toHaveCount(0);

  await page.unrouteAll();
  const doctor = await stand(page, 'doctor', { now: NOTHING });
  await page.goto('/docks');
  await expect(page.getByRole('heading', { name: 'Your requests' })).toBeVisible();
  expect(doctor.reads()).toBe(0);
});

test('the Overview has one line while terms wait, and only for the owner', async ({ page }) => {
  await stand(page, 'owner', { now: { ...NOTHING, waiting: TERMS } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/overview');
  await expect(page.getByText('Autopay is waiting for your approval.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.getByRole('button', { name: 'See the terms' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Approve in UPI app' })).toBeVisible();

  await page.unrouteAll();
  const doctor = await stand(page, 'doctor', { now: { ...NOTHING, waiting: TERMS } });
  await page.goto('/overview');
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Autopay is waiting')).toHaveCount(0);
  expect(doctor.reads()).toBe(0);
});
