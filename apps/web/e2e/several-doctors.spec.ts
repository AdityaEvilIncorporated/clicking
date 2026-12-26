import { expect, test } from './signed-in';

// T-175: a clinic with two doctors. Made-up data; the API is mocked.

const doctors = [
  { id: 'd1', name: 'Dr. One', specialty: null, fee_inr: 400 },
  { id: 'd2', name: 'Dr. Two', specialty: null, fee_inr: null },
];

test('the owner sets one doctor’s hours, and the list says whose time it is', async ({ page }) => {
  const saved: [string, unknown][] = [];
  await page.route('**/api/d/appointments/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'PUT') {
      saved.push([path, request.postDataJSON()]);
      return route.fulfill({ json: { ok: true } });
    }
    if (path.endsWith('/hours')) {
      return route.fulfill({
        json: {
          ok: true,
          doctors: doctors.map((d) => ({ id: d.id, name: d.name, slotMins: null, windows: [] })),
        },
      });
    }
    const slots = doctors.map((d) => ({
      slotDate: '2026-12-28',
      slotTime: '10:00',
      slotTimeLabel: '10:00 AM',
      durationMins: 15,
      doctorId: d.id,
      doctorName: d.name,
      booking: null,
    }));
    return route.fulfill({
      json: { ok: true, canEditHours: true, doctors, days: [{ date: '2026-12-28', slots }] },
    });
  });
  await page.goto('/appointments?docks=appointments');
  await expect(page.getByRole('cell', { name: 'Dr. Two', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Appointment hours' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Doctor').selectOption('Dr. Two');
  await dialog.getByLabel('Monday, from', { exact: true }).fill('10:00');
  await dialog.getByRole('button', { name: 'Save hours' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Monday: enter both times, from and to.');
  await dialog.getByLabel('Monday, to', { exact: true }).fill('12:00');
  await dialog.getByRole('button', { name: 'Save hours' }).click();
  await expect(page.getByText('Hours saved for Dr. Two.')).toBeVisible();
  expect(saved).toEqual([
    [
      '/api/d/appointments/hours/d2',
      { slotMins: 15, windows: [{ day: 1, start: '10:00', end: '12:00' }] },
    ],
  ]);
});

test('the fee at the front desk follows the chosen doctor', async ({ page }) => {
  await page.route('**/api/d/reception-queue/**', (route) =>
    route.request().url().includes('/state')
      ? route.fulfill({
          json: {
            ok: true,
            settings: { default_fee_inr: 500, token_prefix: 'A', require_ambient_consent: true },
            doctors,
            in_cabin: [],
            waiting: [],
            print_tray: [],
            stats: { total_waiting: 0, in_cabin_count: 0, avg_wait_minutes: 0 },
          },
        })
      : route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' }),
  );
  await page.goto('/reception-queue?docks=reception-queue');
  const form = page.getByRole('form', { name: 'New token' });
  const fee = form.getByLabel('Fee, ₹');
  await expect(fee).toHaveValue('500');
  await form.getByLabel('Doctor').selectOption('Dr. One');
  await expect(fee).toHaveValue('400');
  await form.getByLabel('Doctor').selectOption('Dr. Two');
  await expect(fee).toHaveValue('500');
});
