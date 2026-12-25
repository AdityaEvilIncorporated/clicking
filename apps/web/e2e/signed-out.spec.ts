import { expect, test, type Page } from '@playwright/test';

/* Nobody signed in, or no clinic chosen: every clinic address leads to the sign-in and back. */

const CLINIC = '00000000-0000-4000-8000-0000000000a1';

async function setUp(page: Page, start: { signedIn: boolean; hasClinic?: boolean }) {
  const now = { signedIn: start.signedIn, chosen: false };
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
      if (pathname === '/api/auth/email-otp/send-verification-otp') return json({ success: true });
      if (pathname === '/api/auth/sign-in/email-otp') {
        now.signedIn = true;
        return json({ token: 'x', user: { id: 'u1' } });
      }
      if (!now.signedIn) {
        return json({ ok: false, code: 'UNAUTHENTICATED', error: 'Sign in required' }, 401);
      }
      if (pathname === '/api/workspaces/select') {
        now.chosen = true;
        return json({ ok: true });
      }
      if (pathname === '/api/me') {
        return json({
          ok: true,
          user: { id: 'u1', email: 'staff@example.test', full_name: 'Test Staff' },
          memberships:
            start.hasClinic === false
              ? []
              : [{ clinic_id: CLINIC, clinic_name: 'Test Clinic', role: 'owner' }],
          activeClinicId: now.chosen ? CLINIC : null,
          activeRole: now.chosen ? 'owner' : null,
        });
      }
      if (pathname === '/api/docks') return json({ enabled: [], role: 'owner' });
      return json({ ok: false }, 404);
    },
  );
  return now;
}

const signInHeading = (page: Page) => page.getByRole('heading', { name: 'Sign in' });

async function signIn(page: Page) {
  await page.getByLabel('Email', { exact: true }).fill('staff@example.test');
  await page.getByLabel('6-digit code from the email').fill('482910');
  await page.getByRole('button', { name: 'Continue' }).click();
}

for (const path of [
  ...['/settings', '/reception', '/reception-queue', '/patients', '/consult', '/overview'],
  ...['/fee-tally', '/templates', '/docks'],
]) {
  test(`signed out, ${path} shows the sign-in`, async ({ page }) => {
    await setUp(page, { signedIn: false });
    await page.goto(path);
    await expect(signInHeading(page)).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  });
}

test('after the sign-in, the page that was asked for opens', async ({ page }) => {
  await setUp(page, { signedIn: false });
  await page.goto('/patients?from=link');
  await expect(signInHeading(page)).toBeVisible();
  await signIn(page);
  await expect(page).toHaveURL(/\/patients\?from=link$/);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
});

test('signed in without a chosen clinic: the clinic is chosen, then the page opens', async ({
  page,
}) => {
  const now = await setUp(page, { signedIn: true });
  await page.goto('/settings');
  await expect.poll(() => now.chosen).toBe(true);
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
});

test('signed in without any clinic: it says so, with a way out', async ({ page }) => {
  await setUp(page, { signedIn: true, hasClinic: false });
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'No invitation yet' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Use another address' })).toBeVisible();
});

test('Back after the session ended does not open the clinic again', async ({ page }) => {
  const now = await setUp(page, { signedIn: true });
  now.chosen = true;
  await page.goto('/patients');
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await page.evaluate(() => {
    window.history.pushState({}, '', '/login');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  now.signedIn = false;
  await page.goBack();
  await expect(signInHeading(page)).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
});
