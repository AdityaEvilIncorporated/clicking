import { expect, test } from './signed-in';

test('staff can report a problem from the sidebar with no-PHI reminder', async ({ page }) => {
  let submitted: Record<string, unknown> | null = null;
  await page.route('**/api/support/reports', async (route) => {
    submitted = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
    await route.fulfill({
      status: 201,
      json: {
        ok: true,
        id: '12345678-0000-4000-8000-000000000001',
        created_at: '2026-12-29T00:00:00Z',
      },
    });
  });
  await page.route('**/api/d/reception-queue/**', (route) =>
    route.fulfill({
      json: {
        ok: true,
        front_desk: true,
        doctors: [],
        waiting: [],
        in_cabin: [],
        print_tray: [],
        done: [],
      },
    }),
  );

  await page.goto('/reception?docks=reception-queue');
  await page.getByRole('button', { name: 'Report a problem' }).click();
  const dialog = page.getByRole('dialog', { name: 'Report a problem' });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText('Do not include patient names, phone numbers, or medical details.'),
  ).toBeVisible();
  await dialog.getByLabel('Area').selectOption('billing_print');
  await dialog.getByRole('radio', { name: /Urgent/ }).check();
  await dialog.getByLabel('Short summary').fill('Receipt margin clipped');
  await dialog.getByLabel('What happened').fill('Top border clipped slightly on print preview.');
  await dialog.getByRole('button', { name: 'Send report' }).click();
  await expect(dialog.getByText('Report sent.')).toBeVisible();
  await expect(dialog.getByText(/Reference: 12345678/)).toBeVisible();
  expect(submitted).toMatchObject({
    category: 'billing_print',
    urgency: 'urgent',
    subject: 'Receipt margin clipped',
    page_path: '/reception',
  });
});

test('staff can open report dialog with Alt+Shift+R, use quick chips, and view My reports', async ({
  page,
}) => {
  await page.route('**/api/support/my-reports', (route) =>
    route.fulfill({
      json: {
        ok: true,
        items: [
          {
            id: 'abcdef12-0000-4000-8000-000000000001',
            status: 'in_progress',
            urgency: 'urgent',
            error_ref: 'ERR-XYZ-1',
            category: 'reception',
            page_path: '/reception',
            subject: 'Queue did not update',
            admin_note: 'Checking now',
            created_at: '2026-12-29T06:00:00Z',
            updated_at: '2026-12-29T06:10:00Z',
          },
        ],
      },
    }),
  );
  await page.route('**/api/d/reception-queue/**', (route) =>
    route.fulfill({
      json: {
        ok: true,
        front_desk: true,
        doctors: [],
        waiting: [],
        in_cabin: [],
        print_tray: [],
        done: [],
      },
    }),
  );

  await page.goto('/reception?docks=reception-queue');
  await expect(page.getByRole('button', { name: 'Report a problem' })).toBeVisible();
  await page.keyboard.press('Alt+Shift+R');
  const dialog = page.getByRole('dialog', { name: 'Report a problem' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Queue stuck' }).click();
  await expect(dialog.getByLabel('Short summary')).toHaveValue('Queue did not update');
  await dialog.getByRole('button', { name: 'My reports' }).click();
  await expect(dialog.getByText('Checking now')).toBeVisible();
  await expect(dialog.getByText(/Ref ERR-XYZ-1/)).toBeVisible();
});
