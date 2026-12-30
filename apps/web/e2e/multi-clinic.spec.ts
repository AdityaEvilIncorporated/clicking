import { expect, test } from '@playwright/test';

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
  await expect(page.getByRole('combobox', { name: 'Switch clinic' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'My clinics' })).toBeVisible();
  await expect(page.getByText('Alpha Care (current)')).toBeVisible();
  await expect(page.getByRole('table').getByText('Beta Health')).toBeVisible();
  await page.getByRole('button', { name: 'Sync my credentials to other clinics' }).click();
  await expect(page.getByText(/Credentials copied to 1 other clinic/)).toBeVisible();
  expect(synced).toBe(true);

  // A mark that only a page loaded again loses.
  await page.evaluate(() => Object.assign(window, { before: true }));
  await page.getByRole('combobox', { name: 'Switch clinic' }).selectOption(clinicB);
  await page.waitForURL(/\/consult$/);
  await expect(page.getByRole('combobox', { name: 'Switch clinic' })).toHaveValue(clinicB);
  expect(switchedTo).toBe(clinicB);
  // Nothing of the clinic before stays in the page: not its patients, features or live updates.
  expect(await page.evaluate(() => 'before' in window)).toBe(false);
});
