import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { expect, test, type Page } from './signed-in';

/** The owner downloads all of the clinic's data (T-145). The API is mocked; made-up data only. */
async function openPrivacy(page: Page, role: 'owner' | 'doctor') {
  await page.route('**/api/settings', (route) =>
    route.fulfill({
      json: {
        ok: true,
        role,
        clinic: {
          id: '00000000-0000-4000-8000-0000000000a1',
          name: 'Test Clinic Alpha',
          slug: 'test-clinic-alpha',
          city: null,
          state: null,
          data_region: 'ap-mumbai-1',
        },
        settings: {
          practice_type: 'solo',
          phone: null,
          letterhead: { mode: 'blank', paper_size: 'A4', top_margin_mm: 28, bottom_margin_mm: 24 },
          owner_doctor_profile: null,
          updated_at: '2026-12-19T08:00:00.000Z',
        },
        members: [],
        invites: [],
      },
    }),
  );
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Data and privacy' }).click();
}

test('the owner enters a new code and gets one zip with every record', async ({ page }) => {
  let codeEntered = false;
  await page.route('**/api/auth/email-otp/send-verification-otp', (route) =>
    route.fulfill({ json: { success: true } }),
  );
  await page.route('**/api/auth/sign-in/email-otp', (route) => {
    codeEntered = (route.request().postDataJSON() as { otp: string }).otp === '123456';
    return codeEntered
      ? route.fulfill({ json: { token: 't', user: { id: 'u1' } } })
      : route.fulfill({ status: 400, json: { code: 'INVALID_OTP', message: 'Invalid OTP' } });
  });
  await page.route('**/api/clinic-export**', (route) =>
    codeEntered
      ? route.fulfill({
          status: 201,
          json: { ok: true, id: 'x1', parts: [{ id: 'patients', title: 'Patients' }] },
        })
      : route.fulfill({ status: 403, json: { code: 'CODE_NEEDED', method: 'email' } }),
  );
  await page.route('**/api/clinic-export/parts/patients?**', (route) =>
    route.fulfill({
      json: { ok: true, columns: ['Name'], rows: [['Test Patient 1']], next: null },
    }),
  );
  await page.route('**/api/clinic-export/files?**', (route) =>
    route.fulfill({
      json: { ok: true, files: [{ id: 'f1', name: 'Prescriptions/one.pdf' }], next: null },
    }),
  );
  await page.route('**/api/clinic-export/files/f1?**', (route) => route.fulfill({ body: 'PDF' }));

  await openPrivacy(page, 'owner');
  await page.getByRole('button', { name: 'Download all data' }).click();
  await expect(page.getByText('the 6-digit code we sent to staff@example.test')).toBeVisible();
  await page.getByLabel('6-digit code').fill('000000');
  await page.getByRole('button', { name: 'Check and download' }).click();
  await expect(page.getByRole('alert')).toContainText('That code is wrong or too old');

  await page.getByLabel('6-digit code').fill('123456');
  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Check and download' }).click();
  const download = await waiting;
  expect(download.suggestedFilename()).toMatch(/^Test Clinic Alpha data \d{4}-\d\d-\d\d\.zip$/);
  await expect(page.getByText('Your data is downloaded.')).toBeVisible();

  const zip = unzipSync(new Uint8Array(await readFile(await download.path())));
  expect(Object.keys(zip).sort()).toEqual([
    'Clinic records.xlsx',
    'Prescriptions/one.pdf',
    'Read me.txt',
  ]);
  expect(strFromU8(zip['Read me.txt'] ?? new Uint8Array())).toContain('- Patients: 1');
});

test('a doctor who is not the owner reads who can do it, and has no button', async ({ page }) => {
  await openPrivacy(page, 'doctor');
  await expect(
    page.getByText("The clinic's owner can download all of the clinic's data here."),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download all data' })).toHaveCount(0);
});
