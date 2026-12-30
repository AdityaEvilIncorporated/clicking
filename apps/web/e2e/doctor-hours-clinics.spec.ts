import { expect, test } from './signed-in';

// T-181: a doctor sets their own hours in each of their clinics. Made-up data; the API is mocked.

const WEST = '00000000-0000-4000-8000-0000000000a1';
const EAST = '00000000-0000-4000-8000-0000000000b2';
const ME = '00000000-0000-4000-8000-00000000d001';

test('a doctor sets their hours for each clinic, and can’t be in two at once', async ({ page }) => {
  const saved: [string | undefined, unknown][] = [];
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const clinic = request.headers()['x-clinic-id'];
      if (path === '/api/docks')
        return route.fulfill({ json: { enabled: ['appointments'], role: 'doctor' } });
      if (path === '/api/me')
        return route.fulfill({
          json: {
            ok: true,
            user: { id: ME, email: 'doctor@example.test', full_name: 'Dr. Test' },
            memberships: [
              { clinic_id: WEST, clinic_name: 'Test West', role: 'doctor' },
              { clinic_id: EAST, clinic_name: 'Test East', role: 'doctor' },
            ],
            activeClinicId: WEST,
            activeRole: 'doctor',
          },
        });
      if (path === '/api/d/appointments/schedule')
        return route.fulfill({ status: 403, json: { error: 'front_desk_only' } });
      if (path === '/api/d/appointments/hours')
        return route.fulfill({
          json: {
            ok: true,
            doctors: [
              {
                ...{ id: ME, name: 'Dr. Test', slotMins: 15 },
                windows: clinic === WEST ? [{ day: 1, start: '10:00', end: '13:00' }] : [],
              },
            ],
          },
        });
      if (path === `/api/d/appointments/hours/${ME}`) {
        saved.push([clinic, request.postDataJSON()]);
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ status: 404, json: { ok: false } });
    },
  );
  await page.goto('/patients');
  await page.getByRole('link', { name: 'My hours' }).click();
  await page.getByRole('button', { name: 'Set my hours' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Monday, from', { exact: true })).toHaveValue('10:00');

  await dialog.getByLabel('Clinic').selectOption('Test East');
  await expect(dialog.getByText('Monday, 10:00 AM to 1:00 PM.')).toBeVisible();
  await dialog.getByLabel('Monday, from', { exact: true }).fill('12:00');
  await dialog.getByLabel('Monday, to', { exact: true }).fill('15:00');
  await dialog.getByRole('button', { name: 'Save hours' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(
    'Monday: this doctor is at Test West from 10:00 AM to 1:00 PM.',
  );
  await dialog.getByLabel('Monday, from', { exact: true }).fill('17:00');
  await dialog.getByLabel('Monday, to', { exact: true }).fill('20:00');
  await dialog.getByRole('button', { name: 'Save hours' }).click();
  await expect(page.getByText('Hours saved for Dr. Test at Test East.')).toBeVisible();
  expect(saved).toEqual([
    [EAST, { slotMins: 15, windows: [{ day: 1, start: '17:00', end: '20:00' }] }],
  ]);
});
