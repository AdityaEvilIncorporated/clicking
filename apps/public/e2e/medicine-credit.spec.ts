import { expect, test } from '@playwright/test';

/* T-140: the licence of the medicine list asks for a credit line while that list is in use. */
const credit = 'medicine-list-credit';

for (const [name, release, shown] of [
  ['a real list is in use', '2026-12-15', true],
  ['no real list is in use', null, false],
] as const) {
  test(`terms page: ${name}`, async ({ page }) => {
    await page.route('**/api/public/medicine-list', (route) =>
      route.fulfill({ json: { ok: true, release } }),
    );
    const answered = page.waitForResponse('**/api/public/medicine-list');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/legal/terms');
    await answered;
    if (!shown) return expect(page.getByTestId(credit)).toHaveCount(0);
    await expect(page.getByTestId(credit)).toContainText('release of 15 December 2026');
    await expect(page.getByTestId(credit).getByRole('link')).toHaveAttribute(
      'href',
      'https://creativecommons.org/licenses/by/4.0/',
    );
    const tooWide = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(tooWide).toBe(false);
    await page.screenshot({ path: 'test-results/T-140-credit-phone.png', fullPage: true });
  });
}

test('the credit line stands on the terms page only', async ({ page }) => {
  let asked = false;
  await page.route('**/api/public/medicine-list', (route) => {
    asked = true;
    return route.fulfill({ json: { ok: true, release: '2026-12-15' } });
  });
  await page.goto('/legal/privacy');
  await expect(page.getByRole('heading', { name: 'Privacy policy' })).toBeVisible();
  await expect(page.getByTestId(credit)).toHaveCount(0);
  expect(asked).toBe(false);
});
