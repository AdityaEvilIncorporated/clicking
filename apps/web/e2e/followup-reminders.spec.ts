import { expect, test } from './signed-in';

// T-109 + T-160: follow-up reminders & tracking in the Soma look. Made-up data; the API is mocked.

const item = {
  id: 'r1',
  patient_id: '00000000-0000-4000-8000-00000000p001',
  patient_name: 'Asha Test',
  patient_phone_masked: '•••• 0001',
  due_date: '2026-12-21',
  language: 'en',
  status: 'sent',
  consent_granted: false,
  is_overdue: true,
  days_overdue: 3,
  reason: 'BP recheck',
  contact_attempts: 1,
  last_outcome: null,
};
const queue = {
  ok: true,
  today: '2026-12-24',
  default_due_date: '2026-12-31',
  items: [item],
  counts: { due: 1, overdue: 1, upcoming: 0, sent: 1, skipped: 0, all: 1 },
  tracking: {
    due_today: 0,
    overdue: 1,
    awaiting_return: 0,
    returned_30d: 1,
    total_due_30d: 2,
    return_rate_pct: 50,
  },
};

test('every reminder tracking action works and fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const patches: Record<string, unknown>[] = [];
  await page.route('**/api/patients/search', (route) =>
    route.fulfill({
      json: { ok: true, patients: [{ id: item.patient_id, full_name: 'Asha Test' }] },
    }),
  );
  await page.route('**/api/patients?*', (route) =>
    route.fulfill({
      json: { ok: true, patients: [{ id: item.patient_id, full_name: 'Asha Test' }] },
    }),
  );
  await page.route('**/api/d/followup-reminders/**', (route) => {
    const request = route.request();
    if (request.method() === 'PATCH') {
      patches.push(request.postDataJSON() as Record<string, unknown>);
    }
    return route.fulfill({ json: request.method() === 'GET' ? queue : { ok: true, item } });
  });
  await page.goto('/followup-reminders?docks=followup-reminders');

  await expect(page.getByTestId('followup-tracking-strip')).toContainText('50%');
  await expect(page.getByText('BP recheck')).toBeVisible();
  await expect(page.getByText('3 days late')).toBeVisible();
  await expect(page.getByText('Has not agreed to WhatsApp')).toBeVisible();

  await page.getByRole('button', { name: 'No answer' }).click();
  await expect(page.getByText('Call outcome saved.')).toBeVisible();

  await page.getByLabel('Reschedule Asha Test').fill('2026-12-30');
  await page.getByRole('button', { name: 'Reschedule' }).click();
  await expect(page.getByText('Follow-up date updated.')).toBeVisible();

  await page.getByRole('button', { name: 'Mark as done' }).click();
  await expect(page.getByText('Marked as done.')).toBeVisible();

  await page.getByRole('button', { name: 'Skip' }).click();
  await expect(page.getByText('Reminder skipped.')).toBeVisible();

  await page.getByRole('button', { name: 'Add follow-up' }).click();
  await page.getByLabel('Search patient (name or phone)').fill('Asha');
  await expect(page.getByLabel('Due Date')).toHaveValue('2026-12-31');
  await expect(page.getByLabel('Internal reason / note')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('radio', { name: 'हिन्दी' }).click();
  await expect(page.getByRole('heading', { name: 'फ़ॉलो-अप रिमाइंडर' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(patches.some((p) => p.outcome === 'no_answer')).toBe(true);
});
