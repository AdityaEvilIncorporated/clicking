import { expect, test } from '@playwright/test';

test('admin serves the Super Admin login gate', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Clinic OS · Super Admin' })).toBeVisible();
});
