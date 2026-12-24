import { expect, test } from '@playwright/test';

// T-109: follow-up reminders in the new look. Made-up data; the API is mocked.

const item = {
  id: 'r1',
  patient_name: 'Asha Test',
  patient_phone_masked: 'xxxx 0001',
  due_date: '2026-12-24',
  language: 'en',
  status: 'pending',
  consent_granted: false,
};
const queue = {
  ok: true,
  today: '2026-12-24',
  items: [item],
  counts: { due: 1, upcoming: 0, sent: 0, skipped: 0, all: 1 },
};

test('every reminder action works and fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const calls: string[] = [];
  await page.route('**/api/d/followup-reminders/**', (route) => {
    const request = route.request();
    calls.push(request.method());
    return route.fulfill({ json: request.method() === 'GET' ? queue : { ok: true, item } });
  });
  await page.goto('/followup-reminders?docks=followup-reminders');

  await expect(page.getByText('No Consent')).toBeVisible();
  await page.getByLabel('Reschedule Asha Test').fill('2026-12-30');
  await page.getByRole('button', { name: 'Reschedule' }).click();
  await expect(page.getByText('Follow-up date updated.')).toBeVisible();
  await page.getByRole('button', { name: 'Mark Done' }).click();
  await expect(page.getByText('Marked as done.')).toBeVisible();
  await page.getByRole('button', { name: 'Skip' }).click();
  await expect(page.getByText('Reminder skipped.')).toBeVisible();
  await page.getByRole('button', { name: 'Schedule Follow-up' }).click();
  await expect(page.getByLabel('Due Date')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('radio', { name: 'हिन्दी' }).click();
  await expect(page.getByRole('heading', { name: 'फ़ॉलो-अप रिमाइंडर' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
