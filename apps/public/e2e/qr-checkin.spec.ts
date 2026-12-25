import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { expect, test } from '@playwright/test';

test('C4 QR self check-in: no lookup, empty consent boxes, EN/हिन्दी toggle with lazy Devanagari font, and token card on 360px', async ({
  page,
}) => {
  const externalRequests: string[] = [];
  const devanagariRequests: string[] = [];
  const checkinCalls: string[] = [];
  let submitted: unknown = null;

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
    checkinCalls.push(url.split('/').pop() ?? '');
    if (url.endsWith('/info')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          clinic: { name: 'Arogya Care', slug: 'arogya-care-clinic', city: 'Pune', state: 'MH' },
          tokenPrefix: 'Q',
          symptomChips: ['Fever', 'Cough / Cold', 'Follow-up'],
        }),
      });
      return;
    }
    if (url.endsWith('/submit')) {
      submitted = req.postDataJSON();
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          tokenNumber: 7,
          token: 'Q-7',
          waitingAhead: 2,
          estimatedWaitMinutes: 15,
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
  await page.getByLabel('Full Name').fill('Ramesh Test');
  await page.getByRole('spinbutton', { name: 'Age' }).fill('48');

  // Consent is opt-in: both boxes start empty, and only the visitor's own tick is sent.
  const whatsapp = page.getByRole('checkbox', { name: /^I agree to WhatsApp messages\./ });
  const voice = page.getByRole('checkbox', { name: /^I agree to the recording\./ });
  await expect(whatsapp).not.toBeChecked();
  await expect(voice).not.toBeChecked();
  await whatsapp.check();

  // Select symptom chip + toggle Hindi cleanly (strictly single language)
  await page.getByRole('button', { name: 'Fever' }).click();
  await page.getByRole('button', { name: 'हिन्दी' }).click();
  await expect(page.getByRole('heading', { name: 'त्वरित सेल्फ चेक-इन' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Quick Self Check-In' })).toHaveCount(0);

  await page.getByRole('button', { name: 'EN' }).click();
  await page.getByRole('button', { name: 'Get Token' }).click();

  await expect(page.getByText('Checked In')).toBeVisible();
  await expect(page.getByText('Q-7')).toBeVisible();
  await expect(page.getByText('Ramesh · Est. wait 15 mins')).toBeVisible();
  await expect(page.getByText('Show this number at the reception desk.')).toBeVisible();
  await expect(page.getByText('Wait for the new number to be called, not this one.')).toBeVisible();
  expect(submitted).toEqual({
    phone: '9820144120',
    fullName: 'Ramesh Test',
    ageYears: 48,
    sex: null,
    symptomChip: 'Fever',
    consentWhatsapp: true,
    consentAmbient: false,
    language: 'en',
    noticeVersion: CONSENT_NOTICE_VERSION,
  });
  // The page never asks the server about the phone number.
  expect(new Set(checkinCalls)).toEqual(new Set(['info', 'submit']));

  const hasOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(hasOverflow).toBe(false);
  await expect.poll(() => devanagariRequests.length).toBeGreaterThan(0);
  expect(externalRequests).toEqual([]);
});

test('C4 keeps the number on the phone for the day, and the form does not come back', async ({
  page,
}) => {
  let given = 6;
  await page.route('**/api/public/checkin/test-clinic/**', (route) => {
    if (route.request().url().endsWith('/info')) {
      return route.fulfill({ json: { ok: true, clinic: { name: 'Test Clinic' } } });
    }
    given += 1;
    return route.fulfill({
      status: 201,
      json: { ok: true, tokenNumber: given, token: `Q-${given}`, estimatedWaitMinutes: 15 },
    });
  });
  const checkIn = async (name: string) => {
    await page.getByLabel('Mobile Number').fill('9820144120');
    await page.getByLabel('Full Name').fill(name);
    await page.getByRole('button', { name: 'Get Token' }).click();
  };
  const form = page.locator('#checkin-form');

  await page.clock.install({ time: new Date('2026-12-25T10:00:00+05:30') });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/p/checkin/test-clinic');
  await checkIn('Ramesh Test');
  await expect(page.getByText('Q-7')).toBeVisible();

  // A reload, and coming back to the page later the same day.
  await page.reload();
  await expect(page.getByText('Q-7')).toBeVisible();
  await expect(page.getByText('Est. wait')).toHaveCount(0);
  await expect(form).toHaveCount(0);
  await page.goto('/');
  await page.goto('/p/checkin/test-clinic');
  await expect(page.getByText('Q-7')).toBeVisible();

  // The form opens for someone else only when it is asked for, and both numbers stay.
  await page.getByRole('button', { name: 'Check in another family member' }).click();
  await page.getByRole('button', { name: 'Back to my number' }).click();
  await expect(page.getByText('Q-7')).toBeVisible();
  await page.getByRole('button', { name: 'Check in another family member' }).click();
  await checkIn('Sunita Test');
  await expect(page.getByText('Q-8')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Q-7')).toBeVisible();
  await expect(page.getByText('Q-8')).toBeVisible();

  // Only the numbers and their times are on the phone.
  const kept = await page.evaluate(() => JSON.stringify({ ...window.localStorage }));
  expect(kept).toContain('Q-8');
  expect(kept).not.toMatch(/9820144120|Ramesh|Sunita/);

  // Another clinic's link, and the next day, start with the form.
  await page.goto('/p/checkin/other-clinic');
  await expect(form).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-12-26T00:05:00+05:30'));
  await page.goto('/p/checkin/test-clinic');
  await expect(form).toBeVisible();
});
