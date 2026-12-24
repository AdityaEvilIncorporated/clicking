import { expect, test } from '@playwright/test';

test('a signed-out visit to / lands on sign in', async ({ page }) => {
  await page.route('**/api/me', (route) => route.fulfill({ status: 401, body: '{}' }));
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('each role starts on its own screen', async ({ page }) => {
  let role = 'receptionist';
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          user: { email: 'staff@example.test', full_name: 'Test Staff' },
          memberships: [{ clinic_id: 'c1', clinic_name: 'Test Clinic', role }],
          activeClinicId: 'c1',
          activeRole: role,
        }),
      }),
  );
  for (const [next, path] of [
    ['receptionist', '/reception'],
    ['nurse', '/reception'],
    ['doctor', '/consult'],
    ['owner', '/overview'],
  ] as const) {
    role = next;
    await page.goto('/');
    await expect(page).toHaveURL(new RegExp(`${path}$`));
  }
});

test('/ shows an error with a way to try again when the server is unreachable', async ({
  page,
}) => {
  await page.route('**/api/me', (route) => route.abort());
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Soma could not open.');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});
