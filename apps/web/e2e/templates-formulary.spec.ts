import { expect, test, type Page } from '@playwright/test';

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
  await expect(page.getByRole('dialog', { name: 'Edit Protocol' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'New Protocol' }).click();
  await page.getByLabel('Protocol Name').fill('Cold');
  await page.getByLabel('Medication 1 brand').fill('Testol 500');
  await expect(page.getByLabel('Medication 1 dose')).toHaveValue('');
  await page.getByRole('button', { name: 'Create Protocol' }).click();
  await expect.poll(() => calls).toContain('POST /templates');

  await page.getByRole('button', { name: 'Clone Viral fever', exact: true }).click();
  await expect.poll(() => calls).toContain('POST /templates/t1/clone');

  await page.getByRole('button', { name: 'More for Viral fever', exact: true }).click();
  await page.getByRole('button', { name: 'Delete Viral fever', exact: true }).click();
  await expect.poll(() => calls).toContain('DELETE /templates/t1');

  await page.getByRole('tab', { name: /My Top Medicines/ }).click();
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
