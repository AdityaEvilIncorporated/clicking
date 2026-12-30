import { expect, test } from '@playwright/test';

test('admin serves the Super Admin login gate', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Admin sign-in' })).toBeVisible();
});

test('a sign-in older than 12 hours asks for a new code, not for a new set-up', async ({
  page,
}) => {
  await page.route('**/api/**', (route) =>
    route.fulfill({
      status: 403,
      json: { ok: false, code: 'TWO_FACTOR_REQUIRED', message: 'Verify again' },
    }),
  );
  await page.goto('/payments');
  await expect(page.getByText('It is time for a new code.')).toBeVisible();
  await expect(page.getByText('Set up an authenticator app')).toHaveCount(0);
  await page.getByRole('button', { name: 'Start again with an emailed code' }).click();
  await expect(page.getByLabel('Admin email')).toBeVisible();
});
