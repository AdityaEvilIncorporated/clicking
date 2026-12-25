import { expect, test, type Page } from './signed-in';

/** T-072: the settings form is built from what the API describes. All data is synthetic. */
const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';
const USER_ID = '00000000-0000-4000-8000-0000000001a1';
const WARNING = {
  on: true,
  title: 'Show names in the waiting room?',
  text: 'Everyone in the room will see who is here.',
  accept: 'Show first names',
};

const field = (
  dock_id: string,
  key: string,
  label: string,
  value: unknown,
  extra: object = {},
) => ({
  dock_id,
  key,
  label,
  value,
  kind: 'text',
  ...extra,
});

async function mock(
  page: Page,
  role: 'owner' | 'doctor',
  tvAddresses: readonly (string | null)[] = [],
) {
  const groups = [
    {
      id: '_clinic',
      name: 'Whole clinic',
      fields: [
        field('reception-queue', 'token_prefix', 'Letters before a token number', 'A'),
        field('fee-tally', 'default_fee', 'Consultation fee, ₹', 500, {
          kind: 'number',
          min: 0,
          max: 50000,
          help: 'Filled in for a new visit. Staff can change it.',
        }),
      ],
    },
    {
      id: 'billing',
      name: 'Billing and invoices',
      fields: [
        field('billing', 'clinic_gstin', 'GSTIN', '', { help: 'Printed on new bills.' }),
        field('billing', 'upi_vpa', 'UPI ID', ''),
        field('billing', 'allow_refunds', 'Allow refunds', true, { kind: 'switch' }),
      ],
    },
    {
      id: 'qr-checkin',
      name: 'QR self check-in',
      fields: [
        field('qr-checkin', 'symptom_chips', 'Symptoms to choose from', ['Fever', 'Cough'], {
          kind: 'list',
          max: 12,
        }),
      ],
    },
    {
      id: 'tv-board',
      name: 'Waiting room TV',
      fields: [
        field('tv-board', 'default_show_patient_name', 'Show first names on a new screen', false, {
          kind: 'switch',
          warning: WARNING,
        }),
      ],
    },
  ];
  const saves: { dock_id: string; key: string; value: unknown }[][] = [];
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const json = (body: object, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/me') {
      return json({
        ok: true,
        user: {
          id: USER_ID,
          email: 'owner.a@example.test',
          full_name: 'Dr. Test Owner',
          is_super_admin: false,
          two_factor_enabled: false,
        },
        memberships: [
          {
            clinic_id: CLINIC_ID,
            clinic_name: 'Test Clinic Alpha',
            clinic_slug: 'test-clinic-alpha',
            city: 'Bengaluru',
            role,
          },
        ],
        activeClinicId: CLINIC_ID,
        activeRole: role,
      });
    }
    if (path === '/api/clinic/bootstrap' || path === '/api/settings') {
      return json({
        ok: true,
        role,
        clinic: {
          id: CLINIC_ID,
          name: 'Test Clinic Alpha',
          slug: 'test-clinic-alpha',
          city: 'Bengaluru',
          state: 'Karnataka',
          data_region: 'ap-mumbai-1',
        },
        settings: null,
        members: [],
        invites: [],
        queueCount: 0,
      });
    }
    if (path === '/api/docks') return json({ enabled: ['tv-board'] });
    if (path === '/api/settings/features') {
      if (method === 'PUT') {
        const { changes } = route.request().postDataJSON() as { changes: (typeof saves)[number] };
        if (changes.some((c) => c.value === 'BAD')) {
          return json(
            { ok: false, code: 'VALIDATION_ERROR', error: 'GSTIN: not a valid GSTIN' },
            400,
          );
        }
        saves.push(changes);
        for (const change of changes) {
          const target = groups
            .flatMap((g) => g.fields)
            .find((f) => f.dock_id === change.dock_id && f.key === change.key);
          if (target) target.value = change.value;
        }
      }
      return json({ ok: true, can_edit: role === 'owner', groups });
    }
    if (path === '/api/d/tv-board/devices') {
      return json({
        ok: true,
        devices: tvAddresses.map((publicUrl, i) => ({
          id: `00000000-0000-4000-8000-00000000000${i + 1}`,
          deviceCode: `tv-made-up-${i}`,
          publicUrl,
          label: `Hall TV ${i + 1}`,
          cabinLabel: 'Cabin 7',
          clinicName: 'Test Clinic Alpha',
          clinicSlug: 'test-clinic-alpha',
          doctorDisplay: null,
          showPatientName: false,
          showQrFooter: true,
          lastSeenAt: null,
          createdAt: '2026-12-25T04:00:00.000Z',
        })),
        newScreen: { cabinLabel: 'Cabin 7', showPatientName: false, showQrFooter: true },
      });
    }
    // Vite serves source files from docks/*/api too.
    return route.continue();
  });
  return saves;
}

test('an owner changes feature settings, with a warning before names are shown', async ({
  page,
}, testInfo) => {
  const saves = await mock(page, 'owner');
  await page.setViewportSize({ width: 1366, height: 1000 });
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Feature settings' }).click();
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();

  await page.getByLabel('GSTIN').fill('BAD');
  await save.click();
  await expect(page.getByText('GSTIN: not a valid GSTIN')).toBeVisible();
  await page.getByLabel('GSTIN').fill('');

  await page.getByLabel('Consultation fee').fill('650');
  await page.getByLabel('Symptoms to choose from').fill('Fever, Back pain, ');
  await page.getByRole('switch', { name: 'Allow refunds' }).click();

  const names = page.getByRole('switch', { name: 'Show first names on a new screen' });
  const dialog = page.getByRole('dialog');
  await names.click();
  await expect(dialog.getByText(WARNING.text)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('feature-settings-warning.png') });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(names).not.toBeChecked();
  await names.click();
  await dialog.getByRole('button', { name: WARNING.accept }).click();
  await expect(names).toBeChecked();

  await page.screenshot({ path: testInfo.outputPath('feature-settings.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: testInfo.outputPath('feature-settings-phone.png'),
    fullPage: true,
  });
  await save.click();
  await expect(page.getByText('Settings saved')).toBeVisible();
  // Only what changed is sent, each value in its own type.
  expect(saves).toEqual([
    [
      { dock_id: 'fee-tally', key: 'default_fee', value: 650 },
      { dock_id: 'billing', key: 'allow_refunds', value: false },
      { dock_id: 'qr-checkin', key: 'symptom_chips', value: ['Fever', 'Back pain'] },
      { dock_id: 'tv-board', key: 'default_show_patient_name', value: true },
    ],
  ]);
  await expect(save).toBeDisabled();
});

test('a doctor can read the settings but not change them', async ({ page }) => {
  await mock(page, 'doctor');
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Feature settings' }).click();
  await expect(page.getByText('Only the clinic owner can change these.')).toBeVisible();
  await expect(page.getByLabel('UPI ID')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
});

test('the TV page starts from the clinic’s settings and warns before showing names', async ({
  page,
}, testInfo) => {
  await mock(page, 'owner');
  await page.goto('/tv-board');
  await expect(page.locator('input[value="Cabin 7"]')).toBeVisible();
  const names = page.getByRole('switch', { name: 'Show patient first name' });
  await expect(names).not.toBeChecked();
  await names.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('tv-names-warning.png') });
  await dialog.getByRole('button', { name: 'Keep names hidden' }).click();
  await expect(names).not.toBeChecked();
});

test('a TV’s address is the public site’s, and a missing one is said (T-141)', async ({
  page,
}, testInfo) => {
  const address = 'https://public.example.test/p/tv/tv-made-up-0';
  await mock(page, 'owner', [address, null]);
  await page.goto('/tv-board');
  await expect(page.getByText(address)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open TV view' })).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Open TV view' })).toHaveAttribute('href', address);
  await expect(page.getByRole('button', { name: 'Copy address' })).toHaveCount(1);
  await expect(page.getByText('The address for the TV is not set up yet.')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('tv-address.png') });
});
