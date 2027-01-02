import { expect, test, type Page } from '@playwright/test';

/*
 * T-105 and T-074: Team, History, Safety and one clinic's Details and Team, on a phone width, with
 * the API stood in for. Made-up names only.
 */

const CLINIC = 'clinic-1';

const CHECKS_AFTER = [
  {
    id: 'allergy',
    off: true,
    reason: 'The clinic asked in writing',
    changed_at: '2027-01-02T06:00:00Z',
    changed_by: 'Test Founder',
  },
  { id: 'missing_dose', off: false, reason: null, changed_at: null, changed_by: null },
];

const DETAIL = {
  ok: true,
  clinic: {
    id: CLINIC,
    name: 'Test Clinic Alpha',
    slug: 'test-clinic-alpha',
    city: 'Testpur',
    state: 'Karnataka',
    address: null,
    timezone: 'Asia/Kolkata',
    data_region: 'ap-mumbai-1',
    created_at: '2026-12-20T00:00:00Z',
  },
  subscription: null,
  deal: null,
  plans: [],
  docks: [],
  members: [
    {
      id: 'm1',
      user_id: 'u1',
      role: 'owner',
      active: true,
      created_at: '2026-12-20T00:00:00Z',
      full_name: 'Test Owner',
      email: 'owner@example.test',
    },
  ],
  invites: [
    {
      id: 'i1',
      email: 'desk@example.test',
      full_name: 'Test Desk',
      role: 'receptionist',
      status: 'pending',
      created_at: '2026-12-21T00:00:00Z',
      emailed_at: null,
    },
  ],
  checks: [
    { id: 'allergy', off: false, reason: null, changed_at: null, changed_by: null },
    { id: 'missing_dose', off: false, reason: null, changed_at: null, changed_by: null },
  ],
  requests: [],
  scribe: {
    live: false,
    eval_run_id: null,
    changed_at: null,
    latest_eval: null,
    recent_evals: [],
  },
};

const REPLIES: Record<string, unknown> = {
  '/api/admin/whoami': { ok: true, userId: 'admin-1', twoFactor: true, level: 'super_admin' },
  '/api/admin/requests': { ok: true, requests: [] },
  '/api/admin/people': {
    ok: true,
    people: [
      {
        user_id: 'u1',
        name: 'Test Founder',
        email: 'founder@example.test',
        level: 'super_admin',
        two_factor_enabled: true,
        is_you: true,
        is_first: false,
      },
    ],
    invites: [],
  },
  '/api/admin/history': {
    ok: true,
    page: 1,
    has_more: false,
    people: [],
    items: [
      {
        id: 'h1',
        at: '2026-12-22T09:00:00Z',
        who: 'Test Founder',
        who_email: 'founder@example.test',
        action: 'clinic.updated',
        what: 'Clinic details changed',
        where: 'Test Clinic Alpha',
        before: { name: 'Test Clinic' },
        after: { name: 'Test Clinic Alpha' },
      },
    ],
  },
  '/api/admin/safety': {
    ok: true,
    locks: [{ key: 'a', title: 'History cannot be changed', state: 'on', detail: 'Test' }],
  },
  [`/api/admin/clinics/${CLINIC}`]: DETAIL,
};

async function stand(page: Page) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') {
      const raw = request.postData();
      sent.push({ method: request.method(), path, body: raw ? JSON.parse(raw) : null });
      const reply = {
        ok: true,
        outcome: 'invited',
        mail: path.endsWith('/send') ? 'sent' : 'failed',
        clinic: { id: CLINIC, name: 'Test Clinic Alpha' },
        enabled_docks: [],
        invite_id: 'i2',
        checks: CHECKS_AFTER,
      };
      return route.fulfill({ status: 200, json: reply });
    }
    const reply = REPLIES[path];
    if (reply) return route.fulfill({ status: 200, json: reply });
    return route.fulfill({ status: 404, json: { ok: false, error: 'Not stubbed' } });
  });
  return sent;
}

const fits = async (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('Team, History and Safety fit a phone, and the menu opens by keyboard', async ({ page }) => {
  await stand(page);
  await page.setViewportSize({ width: 360, height: 740 });
  for (const [path, heading, text] of [
    ['/team', 'Team', 'Test Founder'],
    ['/history', 'History', 'Clinic details changed'],
    ['/safety', 'Safety', 'History cannot be changed'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await expect(page.getByText(text).first()).toBeVisible();
    expect(await fits(page), `${path} scrolls sideways`).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`phone${path}.png`), fullPage: true });
  }
  // The menu is out of the way until asked for, so the page has the whole width.
  const menu = page.getByRole('button', { name: 'Menu' });
  await expect(page.getByRole('link', { name: 'Clinics' })).toBeHidden();
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: 'Clinics' })).toBeVisible();
});

test('the first Super Admin can only get a new authenticator, and only from someone else', async ({
  page,
}) => {
  const sent = await stand(page);
  const person = { level: 'super_admin', two_factor_enabled: true };
  const first = { ...person, user_id: 'u1', name: 'Test Founder', email: 'founder@example.test' };
  const second = { ...person, user_id: 'u2', name: 'Test Second', email: 'second@example.test' };
  let you = 'u2';
  await page.route('**/api/admin/people', (route) =>
    route.fulfill({
      json: {
        ok: true,
        people: [first, second].map((p) => ({
          ...p,
          is_first: p.user_id === 'u1',
          is_you: p.user_id === you,
        })),
        invites: [],
      },
    }),
  );
  await page.goto('/team');
  await expect(page.getByText('Nobody can remove them.')).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath('t187-team.png') });
  await page.getByRole('button', { name: 'Reset authenticator for Test Founder' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Remove from the admin')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Change Test Second' }).click();
  await expect(dialog.getByText('Remove from the admin')).toBeVisible();

  you = 'u1';
  await page.reload();
  await expect(page.getByText('Nobody can remove them.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Test Founder/ })).toHaveCount(0);
  expect(sent).toEqual([]);
});

test('a clinic’s details and staff can be changed by clicking', async ({ page }) => {
  const sent = await stand(page);
  await page.goto(`/clinics/${CLINIC}`);

  await page.getByRole('tab', { name: 'Details' }).click();
  await page.getByLabel(/^Address/).fill('14 Test Road');
  await expect(page.getByText('Printed QR codes will stop working.')).toHaveCount(0);
  await page.getByLabel('Web address').fill('test-clinic-new');
  await expect(page.getByText('Printed QR codes will stop working.')).toBeVisible();
  await page.getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByText('Clinic details saved')).toBeVisible();

  await page.getByRole('tab', { name: 'Team' }).click();
  await expect(page.getByText('Not accepted yet, email not sent')).toBeVisible();
  await page.getByRole('button', { name: 'Send again to desk@example.test' }).click();
  await expect(page.getByText('An email was sent to desk@example.test.')).toBeVisible();
  await page.getByRole('button', { name: 'Invite someone' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Their name').fill('Test Nurse');
  await dialog.getByLabel('Their email').fill('nurse@example.test');
  await dialog.getByLabel('Role').selectOption('nurse');
  await dialog.getByRole('button', { name: 'Invite' }).click();
  await expect(
    page.getByText('nurse@example.test is invited. The email to nurse@example.test was not sent.'),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Remove Test Owner' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('Test Owner is removed.')).toBeVisible();

  expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual([
    `PATCH /api/admin/clinics/${CLINIC}`,
    `POST /api/admin/clinics/${CLINIC}/invites/i1/send`,
    `POST /api/admin/clinics/${CLINIC}/staff`,
    `DELETE /api/admin/clinics/${CLINIC}/staff/m1`,
  ]);
  expect(sent[0]?.body).toMatchObject({ address: '14 Test Road', slug: 'test-clinic-new' });

  await page.setViewportSize({ width: 360, height: 740 });
  expect(await fits(page), 'the clinic page scrolls sideways').toBe(true);
  await page.screenshot({ path: test.info().outputPath('phone-clinic-team.png'), fullPage: true });
});

test('a new clinic says when its owner’s email was not sent, and sends it again', async ({
  page,
}) => {
  const sent = await stand(page);
  await page.goto('/clinics');
  await page.getByRole('button', { name: 'Add clinic' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Clinic Name').fill('Test Clinic Alpha');
  await dialog.getByLabel('Owner email (they sign in with it)').fill('owner@example.test');
  await dialog.getByRole('button', { name: 'Create Clinic' }).click();
  await expect(dialog.getByRole('heading', { name: 'The clinic is added' })).toBeVisible();
  await expect(dialog.getByText('The email to owner@example.test was not sent.')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('t126-new-clinic.png') });
  await dialog.getByRole('button', { name: 'Send again' }).click();
  await expect(page).toHaveURL(new RegExp(`/clinics/${CLINIC}$`));
  expect(sent.map((s) => s.path)).toEqual([
    '/api/admin/clinics',
    `/api/admin/clinics/${CLINIC}/invites/i2/send`,
  ]);
});

test('a page that fails says so, and the menu still works', async ({ page }) => {
  await stand(page);
  // An API older than the page: it does not send the invitations yet (seen on 25 December 2026).
  const older = { ...DETAIL, invites: undefined };
  await page.route(`**/api/admin/clinics/${CLINIC}`, (route) => route.fulfill({ json: older }));
  await page.goto(`/clinics/${CLINIC}`);
  await page.getByRole('tab', { name: 'Team' }).click();
  await expect(page.getByRole('alert')).toContainText('This page could not be shown.');
  await expect(page.getByRole('button', { name: 'Load again' })).toBeVisible();
  await page.getByRole('link', { name: 'History' }).click();
  await expect(page.getByRole('heading', { name: 'History', exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a prescription check is switched off only with a reason, which then shows (T-190)', async ({
  page,
}) => {
  const sent = await stand(page);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`/clinics/${CLINIC}`);
  await page.getByRole('tab', { name: 'Requests and safety' }).click();
  const section = page.getByRole('region', { name: 'Prescription checks' });
  await expect(section.getByRole('switch')).toHaveCount(2);
  await section.getByRole('switch', { name: 'Allergies' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Tell the clinic in writing first.');
  await expect(dialog.getByRole('button', { name: 'Switch off' })).toBeDisabled();
  expect(sent).toEqual([]);
  await dialog.getByLabel(/^Reason/).fill('The clinic asked in writing');
  expect(await fits(page)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('ask.png') });
  await dialog.getByRole('button', { name: 'Switch off' }).click();
  await expect(section).toContainText('by Test Founder. Reason: The clinic asked in writing');
  expect(sent).toEqual([
    {
      method: 'PUT',
      path: `/api/admin/clinics/${CLINIC}/checks/allergy`,
      body: { off: true, reason: 'The clinic asked in writing' },
    },
  ]);
  expect(await fits(page)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('off.png') });
});
