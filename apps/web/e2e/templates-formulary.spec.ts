import { expect, test, type Page } from './signed-in';

// T-109: templates and medicines in the new look. Made-up data; the API is mocked.

const template = {
  id: 't1',
  name: 'Viral fever',
  tag: 'General',
  chief_complaints: ['Fever'],
  diagnosis: [],
  advice: ['Fluids'],
  medications: [],
  follow_up: null,
  use_count: 4,
};
const drug = {
  id: 'f1',
  drug_id: 'dr1',
  brand_name: 'Testol 500',
  generic_salt: 'Testamol 500 mg',
  strength: '500 mg',
  dosage_form: 'tablet',
  use_count: 9,
};

async function mock(page: Page, calls: string[] = []) {
  await page.route('**/api/d/templates-formulary/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/d/templates-formulary', '');
    calls.push(`${request.method()} ${path}`);
    if (path === '/templates' && request.method() === 'GET')
      return route.fulfill({ json: { ok: true, templates: [template], count: 1 } });
    if (path === '/formulary' && request.method() === 'GET')
      return route.fulfill({ json: { ok: true, items: [drug], count: 1 } });
    if (path === '/formulary/search')
      return route.fulfill({
        json: {
          ok: true,
          drugs: [{ id: 'dr2', brand_name: 'Demo 10', generic_salt: 'Demozine 10 mg' }],
        },
      });
    if (path === '/formulary')
      return route.fulfill({
        json: { ok: true, item: { ...drug, id: 'f2', drug_id: 'dr2', brand_name: 'Demo 10' } },
      });
    if (request.method() === 'DELETE') return route.fulfill({ json: { ok: true, id: 't1' } });
    const id = path.endsWith('/clone') ? 't3' : 't2';
    return route.fulfill({
      json: { ok: true, template: { ...template, id, name: `Saved ${id}` } },
    });
  });
}

test('every template and medicine action works', async ({ page }) => {
  const calls: string[] = [];
  await mock(page, calls);
  await page.goto('/templates-formulary?docks=templates-formulary');

  await page.getByRole('button', { name: 'Edit Viral fever' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit template' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'New template' }).click();
  await page.getByLabel('Template name').fill('Cold');
  await page.getByLabel('Medication 1 brand').fill('Testol 500');
  await expect(page.getByLabel('Medication 1 dose')).toHaveValue('');
  await page.getByRole('button', { name: 'Create template' }).click();
  await expect.poll(() => calls).toContain('POST /templates');

  await page.getByRole('button', { name: 'Copy Viral fever', exact: true }).click();
  await expect.poll(() => calls).toContain('POST /templates/t1/clone');

  await page.getByRole('button', { name: 'More for Viral fever', exact: true }).click();
  await page.getByRole('button', { name: 'Delete Viral fever', exact: true }).click();
  await expect.poll(() => calls).toContain('DELETE /templates/t1');

  await page.getByRole('tab', { name: /My medicines/ }).click();
  await page.getByRole('button', { name: 'Add Medicine' }).click();
  await page.getByRole('button', { name: 'Add Demo 10' }).click();
  await expect(page.getByRole('button', { name: 'Added Demo 10' })).toBeDisabled();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Remove Testol 500' }).click();
  await expect.poll(() => calls).toContain('DELETE /formulary/dr1');
});

test('fits a phone screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  await page.goto('/templates-formulary?docks=templates-formulary');
  await expect(page.getByText('Viral fever', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('an uploaded list is saved only as the doctor chose (T-146)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  const row = { salt: null, strength: null, form: null, candidates: [], duplicate_of_line: null };
  const listed = {
    id: '00000000-0000-4000-8000-0000000000d1',
    brand_name: 'Testol 500',
    generic_salt: 'testamol',
    strength: '500 mg',
    dosage_form: 'tablet',
    schedule: null,
    is_clinic_custom: false,
  };
  const saved: unknown[] = [];
  await page.route('**/formulary/upload/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/doctors'))
      return route.fulfill({
        json: {
          ok: true,
          doctors: [{ id: '00000000-0000-4000-8000-0000000000a1', name: 'Dr Asha' }],
        },
      });
    if (path.endsWith('/preview'))
      return route.fulfill({
        json: {
          ok: true,
          rows: [
            {
              ...row,
              line: 2,
              name: 'Testol 500',
              status: 'found',
              match: listed,
              not_checked: false,
            },
            {
              ...row,
              line: 3,
              name: 'Clinic Syrup',
              status: 'new',
              match: null,
              not_checked: true,
            },
            {
              ...row,
              line: 4,
              name: 'Testal 500',
              status: 'unclear',
              match: null,
              candidates: [listed],
              not_checked: true,
            },
          ],
          summary: { total: 3, found: 1, new_count: 1, unclear: 1, not_checked: 2, duplicates: 0 },
        },
      });
    saved.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        ok: true,
        added_custom: 1,
        added_formulary: 2,
        already_present: 0,
        skipped: 1,
        not_checked_count: 1,
        doctor_count: 1,
      },
    });
  });
  await page.goto('/templates-formulary?docks=templates-formulary');
  await page.getByRole('tab', { name: 'My medicines' }).click();
  await page.getByRole('button', { name: 'Upload list' }).click();
  await page.locator('input[type=file]').setInputFiles({
    name: 'list.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('name\nTestol 500\nClinic Syrup\nTestal 500'),
  });
  await page.getByRole('button', { name: 'Check file' }).click();
  await expect(page.getByText('Testal 500')).toBeVisible();
  // Nothing sideways on a phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Save medicines' }).click();
  await expect(page.getByRole('button', { name: 'Done' })).toBeVisible();
  expect(saved).toEqual([
    {
      doctor_ids: ['00000000-0000-4000-8000-0000000000a1'],
      items: [
        { line: 2, action: 'use_existing', drug_id: listed.id },
        {
          line: 3,
          action: 'add_new',
          name: 'Clinic Syrup',
          salt: null,
          strength: null,
          form: null,
        },
        // A similar name is never joined by itself.
        { line: 4, action: 'skip' },
      ],
    },
  ]);
});
