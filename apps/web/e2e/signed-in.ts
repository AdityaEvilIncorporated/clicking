import { test as base } from '@playwright/test';

export { expect } from '@playwright/test';
export type { Locator, Page, Route } from '@playwright/test';

/**
 * Somebody of a clinic is signed in, unless the test answers /api/me itself. Without it every clinic
 * page leads to the sign-in. No membership is named, so no menu or name comes from here.
 */
export const test = base.extend<{ signedIn: undefined }>({
  signedIn: [
    async ({ context }, use) => {
      await context.route('**/api/me', (route) =>
        route.fulfill({
          json: {
            ok: true,
            user: { id: 'u1', email: 'staff@example.test', full_name: '' },
            memberships: [],
            activeClinicId: '00000000-0000-4000-8000-0000000000a1',
            activeRole: null,
          },
        }),
      );
      await use(undefined);
    },
    { auto: true },
  ],
});
