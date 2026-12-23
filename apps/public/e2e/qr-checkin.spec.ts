import { expect, test } from '@playwright/test';

test('C4 QR self check-in: family lookup, + New, EN/हिन्दी toggle with lazy Devanagari font, and token card on 360px', async ({
  page,
}) => {
  const externalRequests: string[] = [];
  const devanagariRequests: string[] = [];

  page.on('request', (req) => {
    const url = req.url();
    if (url.toLowerCase().includes('devanagari')) {
      devanagariRequests.push(url);
    }
    if (
      !url.startsWith('http://localhost:') &&
      !url.startsWith('http://127.0.0.1:') &&
      !url.startsWith('data:')
    ) {
      externalRequests.push(url);
    }
  });

  await page.route('**/api/public/checkin/arogya-care-clinic/**', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.endsWith('/info')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          clinic: { name: 'Arogya Care', slug: 'arogya-care-clinic', city: 'Pune', state: 'MH' },
          tokenPrefix: 'A',
          symptomChips: ['Fever', 'Cough / Cold', 'Follow-up'],
        }),
      });
      return;
    }
    if (url.endsWith('/lookup')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          members: [
            {
              id: '00000000-0000-4000-8000-000000000501',
              displayName: 'Ramesh',
              ageYears: 48,
              sex: 'male',
            },
            {
              id: '00000000-0000-4000-8000-000000000502',
              displayName: 'Sunita',
              ageYears: 44,
              sex: 'female',
            },
          ],
        }),
      });
      return;
    }
    if (url.endsWith('/submit')) {
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          encounterId: '00000000-0000-4000-8000-000000000701',
          patientId: '00000000-0000-4000-8000-000000000501',
          tokenNumber: 18,
          token: 'A-18',
          waitingAhead: 2,
          estimatedWaitMinutes: 15,
          displayName: 'Ramesh',
        }),
      });
      return;
    }
    await route.continue();
  });

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/p/checkin/arogya-care-clinic');

  await expect(page.getByText('Arogya Care · Check-In')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Quick Self Check-In' })).toBeVisible();

  await page.getByLabel('Mobile Number').fill('9820144120');
  await expect(page.getByRole('button', { name: 'Ramesh 48M' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sunita 44F' })).toBeVisible();

  // Select symptom chip + toggle Hindi cleanly (strictly single language)
  await page.getByRole('button', { name: 'Fever' }).click();
  await page.getByRole('button', { name: 'हिन्दी' }).click();
  await expect(page.getByRole('heading', { name: 'त्वरित सेल्फ चेक-इन' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Quick Self Check-In' })).toHaveCount(0);

  // Switch back to EN, test + New flow, then select Ramesh 48M and submit
  await page.getByRole('button', { name: 'EN' }).click();
  await page.getByRole('button', { name: '+ New' }).click();
  await expect(page.getByLabel('Full Name')).toBeVisible();
  await page.getByRole('button', { name: 'Ramesh 48M' }).click();
  await page.getByRole('button', { name: 'Get Token' }).click();

  await expect(page.getByText('Checked In')).toBeVisible();
  await expect(page.getByText('A-18')).toBeVisible();
  await expect(page.getByText('Ramesh · Est. wait 15 mins')).toBeVisible();

  const hasOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(hasOverflow).toBe(false);
  await expect.poll(() => devanagariRequests.length).toBeGreaterThan(0);
  expect(externalRequests).toEqual([]);
});
