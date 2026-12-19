import { expect, test } from '@playwright/test';

test('public serves the hello page', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Hello from public' })).toBeVisible();
});
