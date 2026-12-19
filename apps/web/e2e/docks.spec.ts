import { expect, test } from '@playwright/test';

// T-006: hello-dock in the real web app (vite dev). Without the entitlement the route shows the
// LockedFeatureCard and the page chunk is never requested; with it (dev-only ?docks=) the page
// chunk loads lazily and renders.

const isPageChunk = (url: string) => url.includes('HelloDockPage');

test('hello-dock route is locked and its page chunk not downloaded without the dock', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (r) => requested.push(r.url()));
  await page.goto('/hello-dock');
  await expect(page.getByRole('heading', { name: 'Hello dock is not active' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Hello dock' })).toHaveCount(0);
  expect(requested.filter(isPageChunk)).toEqual([]);
});

test('hello-dock page lazy-loads when the dock is enabled', async ({ page }) => {
  const chunk = page.waitForRequest((r) => isPageChunk(r.url()));
  await page.goto('/hello-dock?docks=hello-dock');
  await chunk;
  await expect(page.locator('[data-dock-page="hello-dock"]')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Hello dock' })).toBeVisible();
});
