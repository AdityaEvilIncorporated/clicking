import { expect, test } from '@playwright/test';

test('public serves the C1 landing page', async ({ page }) => {
  await page.goto('/');
  await expect(
    page.getByRole('heading', {
      name: 'One token. The whole visit.',
    }),
  ).toBeVisible();
});
