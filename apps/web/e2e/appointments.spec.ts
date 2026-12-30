import { expect, test, type Page } from './signed-in';

// T-109: the appointments screen keeps every action in the new look. Made-up data; the API is mocked.

const booking = {
  id: 'b1',
  patientName: 'Asha Test',
  maskedPhone: 'xxxxx 0001',
  reason: 'Sugar follow-up',
  source: 'clinic',
  status: 'booked',
  slotDate: '2026-12-24',
  slotTime: '10:00',
  slotTimeLabel: '10:00 AM',
  durationMins: 15,
  reminderSentAt: null,
  whatsappUrl: 'https://wa.me/910000000001',
};
const slot = (time: string, b: typeof booking | null) => ({
  slotDate: '2026-12-24',
  slotTime: time,
  slotTimeLabel: time,
  doctorId: 'd1',
  doctorName: 'Dr. Test',
  booking: b,
});
const schedule = {
  ok: true,
  doctors: [{ id: 'd1', name: 'Dr. Test', specialty: null }],
  days: [{ date: '2026-12-24', slots: [slot('10:00', booking), slot('10:15', null)] }],
};

async function mock(page: Page, calls: string[] = []) {
  await page.route('**/api/d/appointments/**', async (route) => {
    const request = route.request();
    calls.push(`${request.method()} ${new URL(request.url()).pathname}`);
    if (request.method() === 'GET') return route.fulfill({ json: schedule });
    if (request.url().endsWith('/check-in')) return route.fulfill({ json: { token: 'A7' } });
    return route.fulfill({
      json: { booking: { ...booking, slotDate: '2026-12-24', slotTimeLabel: '10:15' } },
    });
  });
  await page.route('**/api/settings', (route) =>
    route.fulfill({ json: { clinic: { slug: 'test-clinic', name: 'Test Clinic' } } }),
  );
}

test('book, check in, cancel and the week view', async ({ page }) => {
  const calls: string[] = [];
  await mock(page, calls);
  await page.goto('/appointments?docks=appointments');

  await page.getByRole('button', { name: /^Book 10:15/ }).click();
  await expect(page.getByLabel('Time', { exact: true })).toHaveValue('10:15');
  await page.getByLabel('Phone', { exact: true }).fill('9000000001');
  await page.getByLabel('Name', { exact: true }).fill('Ravi Test');
  await page.getByRole('button', { name: 'Book', exact: true }).press('Enter');
  await expect(page.getByRole('link', { name: 'Open WhatsApp Confirmation' })).toBeVisible();

  await page.getByRole('button', { name: 'Check in' }).click();
  await expect(page.getByText('checked in to queue as token A7')).toBeVisible();

  await page.getByRole('button', { name: 'More for Asha Test' }).click();
  await expect(page.getByRole('link', { name: /Send WhatsApp confirmation/ })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel appointment for Asha Test' }).click();
  await expect.poll(() => calls).toContain('PATCH /api/d/appointments/bookings/b1');

  await page.getByRole('tab', { name: 'Week' }).click();
  await expect(page.getByRole('columnheader', { name: 'First free slot' })).toBeVisible();
});

test('a failed load says so and can be retried; no sideways scroll on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let fail = true;
  await mock(page);
  await page.route('**/api/d/appointments/schedule**', (route) =>
    fail ? route.fulfill({ status: 500, json: {} }) : route.fulfill({ json: schedule }),
  );
  await page.goto('/appointments?docks=appointments');
  await expect(page.getByText('Could not load the schedule.')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Asha Test')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('patient search autofill, reschedule dialog, no-show, reopen, date nav and filter', async ({
  page,
}) => {
  const patches: Array<Record<string, unknown>> = [];
  const missedBooking = {
    ...booking,
    id: 'b2',
    patientName: 'Meera Missed',
    status: 'no_show',
    slotDate: '2026-12-24',
    slotTime: '11:00',
    slotTimeLabel: '11:00',
  };
  await page.route('**/api/patients/search', (route) =>
    route.fulfill({
      json: {
        ok: true,
        patients: [
          {
            id: 'p1',
            full_name: 'Kiran Returning',
            phone: '+919000000099',
            age_years: 34,
            sex: 'female',
          },
        ],
      },
    }),
  );
  await page.route('**/api/d/appointments/**', async (route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      return route.fulfill({
        json: {
          ...schedule,
          days: [
            {
              date: '2026-12-24',
              slots: [slot('10:00', booking), slot('10:15', null)],
              bookings: [booking, missedBooking],
            },
          ],
        },
      });
    }
    if (request.method() === 'PATCH') {
      const body = JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;
      patches.push(body);
      return route.fulfill({
        json: {
          booking: {
            ...booking,
            ...body,
            slotDate: String(body.slotDate ?? '2026-12-24'),
            slotTimeLabel: String(body.slotTime ?? '10:00'),
          },
        },
      });
    }
    return route.fulfill({ json: { booking } });
  });
  await page.route('**/api/settings', (route) =>
    route.fulfill({ json: { clinic: { slug: 'test-clinic', name: 'Test Clinic' } } }),
  );

  await page.goto('/appointments?docks=appointments');

  // Quick date navigation shifts date input.
  await page.getByRole('button', { name: 'Next date' }).click();
  await expect(page.getByRole('button', { name: 'Today' })).toBeVisible();

  // Patient search autofills Name and Phone independently.
  await page.getByLabel('Find existing patient').fill('Kiran');
  await page.getByRole('button', { name: /Kiran Returning/ }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Kiran Returning');
  await expect(page.getByLabel('Phone', { exact: true })).toHaveValue('+919000000099');

  // Cancelled & no-show section renders with Reopen action.
  await expect(page.getByText('Meera Missed')).toBeVisible();
  await page.getByRole('button', { name: 'Reopen appointment for Meera Missed' }).click();
  await expect.poll(() => patches).toContainEqual({ status: 'booked' });

  // Reschedule dialog edits slot time and duration.
  await page.getByRole('button', { name: 'More for Asha Test' }).click();
  await page.getByRole('button', { name: 'Reschedule appointment for Asha Test' }).click();
  const dialog = page.getByRole('dialog', { name: 'Reschedule appointment' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Time').fill('11:30');
  await dialog.getByLabel('Duration').selectOption('30');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect
    .poll(() => patches)
    .toContainEqual(expect.objectContaining({ slotTime: '11:30', durationMins: 30 }));

  // Filter hides booked rows on Free slots.
  await page.getByRole('radio', { name: 'Free slots' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Day' }).getByText('Asha Test')).toBeHidden();
});

test('Website & Share dialog switches doctor scope, generates embed code, and renders offline QR', async ({
  page,
}) => {
  await page.route('**/api/d/appointments/**', async (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({
        json: {
          ...schedule,
          publicOrigin: 'https://soma.anatomlabs.in',
        },
      });
    }
    return route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/settings', (route) =>
    route.fulfill({ json: { clinic: { slug: 'test-clinic', name: 'Test Clinic' } } }),
  );

  await page.goto('/appointments?docks=appointments');
  await page.getByRole('button', { name: 'Website and sharing' }).click();
  const dialog = page.getByRole('dialog', { name: 'Website and sharing' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('https://soma.anatomlabs.in/p/book/test-clinic')).toBeVisible();

  await dialog.getByLabel('Doctor link').selectOption('d1');
  await expect(
    dialog.getByText('https://soma.anatomlabs.in/p/book/test-clinic?doctor=d1'),
  ).toBeVisible();

  await dialog.getByRole('button', { name: 'Embed on website' }).click();
  await expect(dialog.getByLabel('Embed iframe code')).toHaveValue(
    /\/p\/embed\/book\/test-clinic\?doctor=d1/,
  );

  await dialog.getByRole('button', { name: 'Book button' }).click();
  await expect(dialog.getByLabel('Floating book button code')).toHaveValue(
    /\/p\/embed\/book\/test-clinic\?doctor=d1/,
  );

  await dialog.getByRole('button', { name: 'QR poster' }).click();
  await expect(dialog.locator('svg[role="img"]')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Print QR poster' })).toBeVisible();
});
