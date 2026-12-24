import { expect, test, type Page } from '@playwright/test';

/* The patient list with a small stand-in for the API (made-up data only). */

const AT = '2026-12-20T05:00:00.000Z';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const person = (n: number) => ({
  id: id(n),
  clinic_id: id(900_000),
  phone: `+9190000${String(n).padStart(5, '0')}`,
  full_name: `Test Person ${n}`,
  age_years: 40,
  sex: 'female',
  weight_kg: null,
  abha_number: null,
  allergies: n === 1 ? [{ substance: 'Penicillin', reaction: null, severity: 'severe' }] : [],
  created_at: AT,
  last_visit_at: null,
  family_count: 0,
});
const newest = Array.from({ length: 200 }, (_, i) => person(i + 1));
const oldest = person(5000);

async function mockApi(page: Page) {
  const seen = { searches: [] as unknown[], addresses: [] as string[] };
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const json = (body: unknown) => route.fulfill({ json: body });
      seen.addresses.push(url.pathname + url.search);
      if (url.pathname === '/api/docks') return json({ ok: true, enabled: [] });
      if (url.pathname === '/api/patients/search') {
        seen.searches.push(req.postDataJSON());
        return json({ ok: true, patients: [oldest] });
      }
      if (url.pathname === '/api/patients') {
        return url.searchParams.has('cursor')
          ? json({ ok: true, patients: [oldest], next_cursor: null })
          : json({ ok: true, patients: newest, next_cursor: 'older' });
      }
      const match = [...newest, oldest].find((p) => url.pathname === `/api/patients/${p.id}`);
      if (match) {
        return json({
          ok: true,
          patient: match,
          familyMembers: [],
          consents: [],
          encounters: [],
          prescriptions: [],
        });
      }
      return json({ ok: true });
    },
  );
  return seen;
}

const rows = (page: Page) => page.getByRole('table', { name: 'Patients' }).locator('tbody tr');

test('search finds a patient who is not among the newest 200', async ({ page }) => {
  const seen = await mockApi(page);
  await page.goto('/patients');
  await expect(rows(page)).toHaveCount(20);
  await expect(page.getByRole('button', { name: 'Test Person 5000, 40 F' })).toHaveCount(0);

  await page.getByLabel('Search patients').fill('Person 5000');
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Test Person 5000, 40 F' }).click();
  await expect(page.getByRole('heading', { name: 'Test Person 5000, 40 F' })).toBeVisible();
  expect(seen.searches.at(-1)).toEqual({ q: 'Person 5000' });
  // The search text never goes in an address.
  expect(seen.addresses.join(' ')).not.toContain('5000%20');
  expect(seen.addresses.join(' ')).not.toContain('q=');
});

test('the list draws 20 rows at a time and then loads older patients', async ({ page }) => {
  await mockApi(page);
  await page.goto('/patients');
  await expect(rows(page)).toHaveCount(20);
  const more = page.getByRole('button', { name: 'Show 20 more' });
  for (let n = 40; n <= 200; n += 20) {
    await more.click();
    await expect(rows(page)).toHaveCount(n);
  }
  await more.click();
  await expect(rows(page)).toHaveCount(201);
  await expect(more).toHaveCount(0);
});

test('works on a phone and by keyboard, with no sideways swiping', async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/patients');
  await expect(rows(page)).toHaveCount(20);
  const overflow = () =>
    page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);

  await page.getByRole('button', { name: 'Test Person 2, 40 F' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Test Person 2, 40 F' })).toBeFocused();

  await page.getByRole('tab', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Delete or erase this patient' }).click();
  await expect(page.getByRole('button', { name: 'Yes, delete or erase' })).toBeVisible();
  await page.getByRole('button', { name: 'Keep this patient' }).click();
  await expect(page.getByRole('button', { name: 'Yes, delete or erase' })).toHaveCount(0);
  expect(await overflow()).toBeLessThanOrEqual(0);
});
