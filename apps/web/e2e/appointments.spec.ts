import { expect, test, type Page } from '@playwright/test';

// T-109: the appointments screen keeps every action in the new look. Made-up data; the API is mocked.

const booking = {
  id: 'b1',
  patientName: 'Asha Test',
  maskedPhone: 'xxxxx 0001',
  reason: 'Sugar follow-up',
  source: 'clinic',
  status: 'booked',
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
