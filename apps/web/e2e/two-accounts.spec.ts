import { expect, test, type Browser, type Page } from '@playwright/test';

/*
 * T-129: reception and the doctor as two separate accounts, on the real API and both databases.
 * Needs the API running against the seeded dev databases (docs/TESTING.md, "Auth (T-009)"):
 *   E2E_LIVE_DB=1 pnpm exec playwright test apps/web/e2e/two-accounts.spec.ts --project=web
 * What each account sees is also checked without a database in front-desk-access.spec.ts.
 */
test.skip(process.env.E2E_LIVE_DB !== '1', 'needs the local API and databases (E2E_LIVE_DB=1)');

const SHOTS = process.env.E2E_SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

/** Signs in on the page, in its own browser profile, and never reloads. */
async function signIn(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext({
    baseURL: 'http://localhost:5173',
    viewport: { width: 1366, height: 768 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Send code' }).click();
  const code = page.getByLabel('6-digit code from the email');
  await expect(page.getByText('We emailed you a 6-digit code.')).toBeVisible();
  const res = await page.request.get(
    `/api/auth/test-otp?channel=email&recipient=${encodeURIComponent(email)}`,
  );
  await code.fill(((await res.json()) as { otp: string }).otp);
  await page.getByRole('button', { name: 'Continue' }).click();
  return page;
}

test('the owner invites reception, reception adds a patient, the doctor sees them', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const run = String(Date.now()).slice(-8);
  const email = `desk-${run}@example.test`;
  const patient = `Test Patient ${run}`;

  // Not invited: no way into the clinic.
  const desk = await signIn(browser, email);
  await expect(
    desk.getByText(`No clinic has invited ${email} yet.`, { exact: false }),
  ).toBeVisible();
  await shot(desk, '1-not-invited');

  // The owner invites this address.
  const owner = await signIn(browser, 'owner.a@example.test');
  await expect(owner).toHaveURL(/\/overview$/);
  await owner.getByRole('link', { name: 'Settings' }).click();
  await owner.getByRole('button', { name: 'Team' }).click();
  await owner.getByRole('button', { name: 'Invite someone' }).click();
  await owner.getByLabel('Full name').fill('Test Desk');
  await owner.getByLabel('Email').fill(email);
  await owner.getByLabel('Role', { exact: true }).selectOption('receptionist');
  await owner.getByRole('button', { name: 'Send invitation' }).click();
  await expect(owner.getByText(`An email was sent to ${email}.`, { exact: false })).toBeVisible();
  await expect(owner.getByRole('cell', { name: email })).toBeVisible();
  await expect(owner.getByRole('row', { name: email })).toContainText('Test Desk');
  await shot(owner, '2-owner-team');

  // Reception gets in, without a reload, and has the whole front desk and no consultation.
  await desk.getByRole('button', { name: 'Check again' }).click();
  await expect(desk).toHaveURL(/\/reception-queue$/);
  await expect(desk.getByRole('heading', { name: 'New token' })).toBeVisible();
  const menu = desk.getByRole('navigation', { name: 'Main' });
  await expect(menu.getByRole('link', { name: 'Patients' })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Consultation' })).toHaveCount(0);

  await desk.getByLabel('Phone or name').fill(`98${run}`);
  await desk.getByLabel('Name', { exact: true }).fill(patient);
  await desk.getByLabel('Age, sex').fill('41F');
  await desk.getByRole('radio', { name: 'Cash' }).click();
  await desk.getByRole('radio', { name: 'Agrees', exact: true }).first().click();
  await expect(desk.getByLabel('Doctor', { exact: true })).toContainText('Test Doctor A');
  await shot(desk, '3-reception-front-desk');
  await desk.getByRole('button', { name: 'Give token' }).click();
  await expect(desk.getByTestId('waiting-queue-list')).toContainText(patient);
  await shot(desk, '4-reception-token-given');
  await desk.goto('/consult');
  await expect(desk.getByText('This page is for the doctor.')).toBeVisible();
  await shot(desk, '5-reception-consult');
  await desk.goto('/overview');
  await expect(desk.getByText("This page is for the clinic's owner.")).toBeVisible();

  // The doctor calls them in, and cannot add anyone.
  const doctor = await signIn(browser, 'doctor.a@example.test');
  await expect(doctor).toHaveURL(/\/consult$/);
  await doctor.getByRole('link', { name: 'Front desk' }).click();
  await doctor.getByRole('button', { name: 'Open the queue' }).click();
  await expect(doctor.getByTestId('waiting-queue-list')).toContainText(patient);
  await expect(doctor.getByRole('heading', { name: 'New token' })).toHaveCount(0);
  await shot(doctor, '6-doctor-queue');
  const refused = await doctor.request.post('/api/patients', {
    data: {},
    headers: { origin: 'http://localhost:5173' },
  });
  expect([refused.status(), ((await refused.json()) as { code: string }).code]).toEqual([
    403,
    'front_desk_only',
  ]);
  // Others may be waiting from an earlier run.
  const inCabin = doctor.getByTestId('in-cabin-card').filter({ hasText: patient });
  await expect(async () => {
    await doctor.getByRole('button', { name: 'Call next' }).click();
    await expect(inCabin).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 40_000 });
  await doctor.goto('/patients');
  await expect(doctor.getByRole('heading', { name: 'Patients' })).toBeVisible();
  await expect(doctor.getByText(patient).first()).toBeVisible();
  await expect(doctor.getByRole('button', { name: 'New patient' })).toHaveCount(0);
  await shot(doctor, '7-doctor-patients');

  // The doctor writes a prescription and approves it.
  await doctor.goto('/consult');
  await doctor.getByRole('button', { name: /^Queue/ }).click();
  await doctor.getByRole('button', { name: new RegExp(patient) }).click();
  await expect(doctor.getByRole('heading', { name: new RegExp(patient) })).toBeVisible();
  await doctor.getByLabel('Add medicine').fill('Test Tonic');
  await doctor.getByText('Add “Test Tonic” manually').click();
  const meds = doctor.getByRole('region', { name: 'Medications' });
  await meds.getByRole('button', { name: 'Select salt' }).click();
  await meds.getByLabel('Salt and strength').fill('Test Salt 100 mg');
  await meds.getByRole('button', { name: 'Set salt' }).click();
  for (const field of ['Dose', 'How often', 'Days']) {
    await meds.getByLabel(field, { exact: true }).selectOption({ index: 1 });
  }
  await doctor.getByRole('button', { name: 'Approve, Print & Send' }).click();
  await expect(doctor.getByText('Prescription v1 approved & saved')).toBeVisible();
  // It reaches the front desk by itself.
  await desk.goto('/reception-queue');
  await desk.getByRole('tab', { name: /to print/ }).click();
  const toPrint = desk.getByLabel('Prescriptions to print').getByText(patient);
  await expect(toPrint).toBeVisible();
  await shot(desk, '8-reception-to-print');
});
