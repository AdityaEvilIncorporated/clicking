import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';

test('multi-clinic user sees sidebar switcher, /my-clinics hub, and credential sync', async ({
  page,
}) => {
  const clinicA = '11111111-1111-4111-8111-111111111111';
  const clinicB = '22222222-2222-4222-8222-222222222222';
  let synced = false;
  let switchedTo: string | null = null;

  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/me') {
        return route.fulfill({
          json: {
            ok: true,
            user: {
              id: '00000000-0000-4000-8000-000000000001',
              email: 'doc@example.test',
              full_name: 'Dr. Multi',
              is_super_admin: false,
              two_factor_enabled: false,
            },
            memberships: [
              {
                clinic_id: clinicA,
                clinic_name: 'Alpha Care',
                clinic_slug: 'alpha-care',
                city: 'Pune',
                role: 'doctor',
              },
              {
                clinic_id: clinicB,
                clinic_name: 'Beta Health',
                clinic_slug: 'beta-health',
                city: 'Mumbai',
                role: 'doctor',
              },
            ],
            activeClinicId: switchedTo ?? clinicA,
            activeRole: 'doctor',
          },
        });
      }
      if (path === '/api/docks') {
        return route.fulfill({ json: { ok: true, enabled: ['appointments'], role: 'doctor' } });
      }
      if (path === '/api/workspaces/summary') {
        return route.fulfill({
          json: {
            ok: true,
            activeClinicId: clinicA,
            owned_count: 0,
            max_owned_clinics: 3,
            may_add_clinic: false,
            clinics: [
              {
                clinic_id: clinicA,
                clinic_name: 'Alpha Care',
                clinic_slug: 'alpha-care',
                city: 'Pune',
                state: 'Maharashtra',
                role: 'doctor',
                doctor_profile_summary: {
                  registration_number: 'MH-123',
                  council: 'MMC',
                  qualifications: ['MBBS'],
                  specialty: 'GP',
                  cabin: 'Cabin 1',
                  has_signature: true,
                },
                waiting_count: 4,
                in_consult_count: 1,
                completed_today: 7,
                appointments_today: 5,
              },
              {
                clinic_id: clinicB,
                clinic_name: 'Beta Health',
                clinic_slug: 'beta-health',
                city: 'Mumbai',
                state: 'Maharashtra',
                role: 'doctor',
                doctor_profile_summary: {
                  registration_number: 'MH-123',
                  council: 'MMC',
                  qualifications: ['MBBS'],
                  specialty: 'GP',
                  cabin: 'Cabin 4',
                  has_signature: false,
                },
                waiting_count: 2,
                in_consult_count: 0,
                completed_today: 3,
                appointments_today: null,
              },
            ],
          },
        });
      }
      if (path === '/api/workspaces/sync-doctor-profile') {
        synced = true;
        return route.fulfill({ json: { ok: true, updated_count: 1 } });
      }
      if (path === '/api/workspaces/select') {
        const body = JSON.parse(route.request().postData() ?? '{}') as { clinic_id?: string };
        switchedTo = body.clinic_id ?? null;
        return route.fulfill({
          json: { ok: true, activeClinicId: switchedTo, activeRole: 'doctor' },
        });
      }
      return route.fulfill({ json: { ok: true } });
    },
  );

  await page.goto('/my-clinics');
  const switcher = page.getByRole('button', { name: /Switch clinic/ });
  await expect(switcher).toContainText('Alpha Care');
  await expect(page.getByRole('heading', { name: 'My clinics' })).toBeVisible();
  await expect(page.getByText('Alpha Care (current)')).toBeVisible();
  await expect(page.getByRole('table').getByText('Beta Health')).toBeVisible();
  await page.getByRole('button', { name: 'Sync my credentials to other clinics' }).click();
  await expect(page.getByText(/Credentials copied to 1 other clinic/)).toBeVisible();
  expect(synced).toBe(true);

  // A mark that only a page loaded again loses.
  await page.evaluate(() => Object.assign(window, { before: true }));
  await switcher.click();
  const list = page.getByRole('list', { name: 'Your clinics' });
  await expect(list.getByText('Pune, open now')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add a clinic' })).toHaveCount(0);
  await list.getByRole('button', { name: /Beta Health/ }).click();
  await page.waitForURL(/\/consult$/);
  await expect(switcher).toContainText('Beta Health');
  expect(switchedTo).toBe(clinicB);
  // Nothing of the clinic before stays in the page: not its patients, features or live updates.
  expect(await page.evaluate(() => 'before' in window)).toBe(false);
});

const CLINIC_A = '11111111-1111-4111-8111-111111111111';
const CLINIC_B = '22222222-2222-4222-8222-222222222222';

/** An owner with one or two clinics. Returns the clinics that were chosen, and drafts refused. */
async function asOwner(
  page: Page,
  {
    clinics = 1,
    mayAdd = true,
    blocked = null,
  }: { clinics?: 1 | 2; mayAdd?: boolean; blocked?: 'paused' | 'price' | null },
) {
  const chosen: string[] = [];
  const created: unknown[] = [];
  const memberships = [
    {
      clinic_id: CLINIC_A,
      clinic_name: 'Alpha Care',
      clinic_slug: 'a',
      city: 'Pune',
      role: 'owner',
    },
    {
      clinic_id: CLINIC_B,
      clinic_name: 'Beta Health',
      clinic_slug: 'b',
      city: 'Mumbai',
      role: 'owner',
    },
  ].slice(0, clinics);
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const path = new URL(route.request().url()).pathname;
      const active = chosen.at(-1) ?? CLINIC_A;
      if (path === '/api/me') {
        return route.fulfill({
          json: {
            ok: true,
            user: { id: 'u1', email: 'o@example.test', full_name: 'Test Owner' },
            memberships,
            activeClinicId: active,
            activeRole: 'owner',
            ...(mayAdd ? { mayAddClinic: true } : {}),
            ...(blocked && active === CLINIC_A
              ? { clinicAccess: { kind: 'blocked', status: 'active', reason: blocked } }
              : {}),
          },
        });
      }
      if (path === '/api/docks') {
        return route.fulfill({ json: { ok: true, enabled: [], role: 'owner' } });
      }
      if (path === '/api/workspaces/summary') {
        return route.fulfill({
          json: {
            ok: true,
            activeClinicId: active,
            owned_count: clinics,
            max_owned_clinics: 3,
            may_add_clinic: mayAdd,
            clinics: memberships
              .map((m) => ({ ...m, state: null, doctor_profile_summary: null }))
              .concat(
                created.length < 2
                  ? []
                  : [
                      {
                        clinic_slug: 'new',
                        city: null as unknown as string,
                        role: 'owner',
                        clinic_id: CLINIC_B,
                        clinic_name: 'New',
                        state: null,
                        doctor_profile_summary: null,
                        ...{ opens_after: 'price' },
                      },
                    ],
              ),
          },
        });
      }
      if (path === '/api/workspaces/select') {
        chosen.push((route.request().postDataJSON() as { clinic_id: string }).clinic_id);
        return route.fulfill({ json: { ok: true } });
      }
      if (path === '/api/onboarding/complete') {
        created.push(route.request().postDataJSON());
        return created.length === 1
          ? route.fulfill({
              status: 503,
              json: { ok: false, error: 'Clinic created, try again.', clinic_id: CLINIC_B },
            })
          : route.fulfill({
              status: 201,
              json: {
                ok: true,
                clinic: { id: CLINIC_B, name: 'New', slug: 'new' },
                opens_later: true,
              },
            });
      }
      return route.fulfill({ json: { ok: true } });
    },
  );
  return { chosen, created };
}

test('an owner of one clinic adds a clinic from the menu, and a retry never makes two', async ({
  page,
}) => {
  const { chosen, created } = await asOwner(page, {});
  await page.goto('/my-clinics');
  // Opened to look: no form in the way.
  await expect(page.getByRole('heading', { name: 'My clinics' })).toBeVisible();
  await expect(page.getByLabel('Clinic name')).toHaveCount(0);
  await page.getByRole('link', { name: 'Add a clinic' }).click();
  await page.getByLabel('Clinic name').fill('New');
  await page.getByRole('button', { name: 'Add clinic', exact: true }).click();
  await expect(page.getByText('Clinic created, try again.')).toBeVisible();
  await page.getByRole('button', { name: 'Add clinic', exact: true }).click();
  // It opens later, so the person stays where they are.
  await expect(page.getByRole('status').filter({ hasText: 'New is added.' })).toBeVisible();
  await expect(page.getByRole('row', { name: /New/ })).toContainText('Not open yet');
  await expect(page.getByLabel('Clinic name')).toHaveCount(0);
  expect(chosen).toEqual([]);
  expect(created).toHaveLength(2);
  expect(created[0]).not.toHaveProperty('clinic_id');
  expect(created[1]).toMatchObject({ clinic_id: CLINIC_B });
});

test('with "Multiple clinics" off nothing offers to add one, and switching still works', async ({
  page,
}) => {
  const { chosen } = await asOwner(page, { clinics: 2, mayAdd: false });
  await page.goto('/my-clinics?add=1');
  await expect(page.getByText(/Adding clinics is not switched on for you/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add a clinic' })).toHaveCount(0);
  await page.getByRole('button', { name: /Switch clinic/ }).click();
  await expect(page.getByRole('link', { name: 'Add a clinic' })).toHaveCount(0);
  await page.getByRole('button', { name: /Beta Health/ }).click();
  await expect(page.getByRole('button', { name: /Switch clinic/ })).toContainText('Beta Health');
  expect(chosen).toEqual([CLINIC_B]);
});

test('a recording in any tab keeps the clinic open', async ({ page, context }) => {
  const { chosen } = await asOwner(page, { clinics: 2 });
  await page.goto('/my-clinics');
  const other = await context.newPage();
  await other.goto(new URL('/robots.txt', page.url()).href);
  await other.evaluate(() => {
    void navigator.locks.request('soma.voice', { mode: 'shared' }, () => new Promise(() => {}));
  });
  await page.getByRole('button', { name: /Switch clinic/ }).click();
  await page.getByRole('button', { name: /Beta Health/ }).click();
  await expect(page.getByRole('alert')).toContainText('A recording is running');
  await expect(page.getByRole('button', { name: 'Switch anyway' })).toHaveCount(0);
  expect(chosen).toEqual([]);
  await other.close();
  // The browser lets go of a closed tab's lock a moment after the tab is gone.
  await expect
    .poll(() => page.evaluate(async () => (await navigator.locks.query()).held?.length))
    .toBe(0);
  await page.getByRole('button', { name: /Beta Health/ }).click();
  await expect.poll(() => chosen).toEqual([CLINIC_B]);
});

test('a paused clinic does not lock its owner out of the other one', async ({ page }) => {
  const { chosen } = await asOwner(page, { clinics: 2, blocked: 'paused' });
  await page.goto('/reception');
  await expect(page.getByRole('heading', { name: 'Clinic access paused' })).toBeVisible();
  await page.getByRole('button', { name: /Beta Health/ }).click();
  await expect(page.getByRole('button', { name: /Switch clinic/ })).toContainText('Beta Health');
  expect(chosen).toEqual([CLINIC_B]);
});

test('a clinic without a price says what it waits for, and the other one stays in reach', async ({
  page,
}) => {
  const { chosen } = await asOwner(page, { clinics: 2, blocked: 'price' });
  await page.goto('/reception');
  await expect(page.getByRole('heading', { name: 'Alpha Care is not open yet' })).toBeVisible();
  await expect(page.getByText(/AnAtom sets the price next/)).toBeVisible();
  await page.getByRole('button', { name: /Beta Health/ }).click();
  await expect(page.getByRole('button', { name: /Switch clinic/ })).toContainText('Beta Health');
  expect(chosen).toEqual([CLINIC_B]);
});

/*
 * The whole way on the real API and both databases, as in two-accounts.spec.ts:
 *   E2E_LIVE_DB=1 pnpm exec playwright test apps/web/e2e/multi-clinic.spec.ts --project=web
 */
test('live: no patient or unsaved work crosses from one clinic to the other', async ({ page }) => {
  test.skip(process.env.E2E_LIVE_DB !== '1', 'needs the local API and databases (E2E_LIVE_DB=1)');
  test.setTimeout(60_000);
  const shot = async (name: string) => {
    if (!process.env.E2E_SHOTS) return;
    // The list has moved to its place.
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
  };
  const run = String(Date.now()).slice(-8);
  const email = `two-clinics-${run}@example.test`;
  const patient = `Test Patient ${run}`;
  const post = async (path: string, data: unknown) => {
    const res = await page.request.post(path, {
      data,
      headers: { origin: 'http://localhost:5173' },
    });
    expect(res.ok(), path).toBe(true);
  };
  // agreement.db.test.ts covers the price and the agreement. Here only the end of them matters.
  const openClinics = () =>
    execFileSync('psql', [
      process.env.E2E_CONTROL_URL ??
        'postgres://clinic_dev:dev_only_not_secret@127.0.0.1:5432/clinic_os_dev',
      '-qc',
      'UPDATE clinics_to_open SET opened_at = now() WHERE opened_at IS NULL',
    ]);
  const switcher = page.getByRole('button', { name: /Switch clinic|Hide clinics/ });
  const switchTo = async (name: string) => {
    await switcher.click();
    await page.getByRole('list', { name: 'Your clinics' }).getByRole('button', { name }).click();
  };

  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByText('We emailed you a 6-digit code.')).toBeVisible();
  const code = await page.request.get(
    `/api/auth/test-otp?channel=email&recipient=${encodeURIComponent(email)}`,
  );
  await page
    .getByLabel('6-digit code from the email')
    .fill(((await code.json()) as { otp: string }).otp);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByLabel('6-digit code from the email')).toHaveCount(0);
  await post('/api/onboarding/complete', { clinic_name: 'Test North', city: 'Pune' });
  openClinics();

  // The second clinic is added from the menu. It is closed at first, and the first one stays open.
  await page.goto('/reception-queue');
  await shot('1-one-clinic');
  await page.getByRole('link', { name: 'Add a clinic' }).click();
  await page.getByLabel('Clinic name').fill('Test South');
  await page.getByLabel('City').fill('Mumbai');
  await shot('2-add-a-clinic');
  await page.getByRole('button', { name: 'Add clinic', exact: true }).click();
  await expect(page.getByText('Test South is added.')).toBeVisible();
  await expect(switcher).toContainText('Test North');
  await shot('7-added');
  await switchTo('Test South');
  await expect(page.getByRole('heading', { name: 'Test South is not open yet' })).toBeVisible();
  await shot('8-not-open-yet');
  await page.getByRole('button', { name: /Test North/ }).click();
  await expect(switcher).toContainText('Test North');
  openClinics();
  await page.goto('/reception-queue');
  await page.getByLabel('Phone or name').fill(`98${run}`);
  await page.getByLabel('Name', { exact: true }).fill(patient);
  await page.getByLabel('Age, sex').fill('41F');
  await page.getByRole('radio', { name: 'Cash' }).click();
  await page.getByRole('radio', { name: 'Agrees', exact: true }).first().click();
  await page.getByRole('button', { name: 'Give token' }).click();
  await expect(page.getByTestId('waiting-queue-list')).toContainText(patient);
  await page.goto('/consult');
  await page.getByRole('button', { name: /^Queue/ }).click();
  await page.getByRole('button', { name: new RegExp(patient) }).click();
  await expect(page.getByRole('heading', { name: new RegExp(patient) })).toBeVisible();

  // The internet fails just then: the switch waits, and nothing is lost.
  const saves = /\/api\/consult\/.*draft/;
  await page.route(saves, (route) => route.abort());
  await page.getByLabel('Add medicine').fill('Test Tonic');
  await page.getByText('Add “Test Tonic” manually').click();
  await switchTo('Test South');
  await expect(page.getByRole('alert').filter({ hasText: 'not saved yet' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Switch anyway' })).toBeVisible();
  await shot('3-not-saved-yet');
  await page.unroute(saves);

  // With the internet back it is saved in its own clinic first, then the other one opens.
  await page
    .getByRole('list', { name: 'Your clinics' })
    .getByRole('button', { name: 'Test South' })
    .click();
  await expect(switcher).toContainText('Test South');
  await expect(page.getByText(patient)).toHaveCount(0);
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/patients');
  await page.goto('/patients');
  await answered;
  await expect(page.getByRole('heading', { name: 'Patients' })).toBeVisible();
  await expect(page.getByText(patient)).toHaveCount(0);
  await shot('4-other-clinic');

  await switchTo('Test North');
  await expect(switcher).toContainText('Test North');
  await page.goto('/consult');
  await page.getByRole('button', { name: /^Queue/ }).click();
  await page.getByRole('button', { name: new RegExp(patient) }).click();
  await expect(page.getByRole('region', { name: 'Medications' })).toContainText('Test Tonic');
  await switcher.click();
  await expect(page.getByRole('link', { name: 'Today in all clinics' })).toBeVisible();
  await shot('5-list-open');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/my-clinics');
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('button', { name: /Switch clinic/ }).click();
  await shot('6-phone');
});
