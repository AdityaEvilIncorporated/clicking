import { expect, test } from '@playwright/test';

const TOKEN = '11111111222233334444555555555555.AbCdEfGhIjKlMnOpQrStUvWxYz012345';

const SAMPLE_PRESCRIPTION = {
  id: '00000000-0000-4000-8000-000000000001',
  version: 1,
  approvedAt: '2026-12-19T09:30:00.000Z',
  language: 'en',
  clinic: { name: 'Arogya Care Clinic' },
  doctor: {
    name: 'Dr. Ananya Sharma',
    qualifications: ['MBBS', 'MD'],
    registrationNumber: 'MMC-2026-44102',
    council: 'Maharashtra Medical Council',
  },
  patient: {
    fullName: 'Ramesh Verma',
    ageYears: 48,
    sex: 'male',
  },
  rx: {
    chief_complaints: [{ text: 'Fever, dry cough', source_quote: null, confidence: null }],
    diagnosis: [
      { text: 'Acute Viral Fever', certainty: 'provisional', source_quote: null, confidence: null },
    ],
    medications: [
      {
        brand: 'Dolo 650',
        generic_salt: 'Paracetamol 650 mg',
        dose: '1 tablet',
        frequency: '1-1-1',
        duration: { value: 5, unit: 'days' },
        route: 'oral',
        instructions: 'after food',
        source_quote: null,
        confidence: null,
      },
      {
        brand: 'Azee 500',
        generic_salt: 'Azithromycin 500 mg',
        dose: '1 tablet',
        frequency: 'OD',
        duration: { value: 3, unit: 'days' },
        route: 'oral',
        instructions: 'after food',
        source_quote: null,
        confidence: null,
      },
    ],
    investigations: [{ name: 'CBC', source_quote: null }],
    advice: [{ text: 'Warm saline gargles, plenty of fluids', source_quote: null }],
    prior_meds_mentioned_not_prescribed: [],
    follow_up: { after_days: 5, condition: null, source_quote: null },
    audio_quality: null,
  },
};

test.use({ viewport: { width: 360, height: 800 } });

test('C2 PIN gate locks after 5 wrong PINs on 360px mobile viewport', async ({ page }) => {
  let attempts = 0;

  await page.route(`**/api/public/rx/${TOKEN}/meta`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        clinicName: 'Arogya Care Clinic',
        expired: false,
        lockedUntil: null,
        language: 'en',
      }),
    });
  });

  await page.route(`**/api/public/rx/${TOKEN}/verify`, async (route) => {
    attempts += 1;
    if (attempts >= 5) {
      await route.fulfill({
        status: 429,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: false,
          code: 'PIN_LOCKED',
          error: 'Locked',
          lockedUntil: new Date(Date.now() + 15 * 60_000).toISOString(),
          attemptsRemaining: 0,
        }),
      });
      return;
    }
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: false,
        code: 'INVALID_PIN',
        error: 'Incorrect PIN',
        attemptsRemaining: 5 - attempts,
      }),
    });
  });

  await page.goto(`/p/rx/${TOKEN}`);
  await expect(page.getByRole('heading', { name: 'Unlock Prescription' })).toBeVisible();

  for (let i = 1; i <= 5; i++) {
    await page.getByRole('button', { name: '0', exact: true }).click();
    await page.getByRole('button', { name: '0', exact: true }).click();
    await page.getByRole('button', { name: '0', exact: true }).click();
    await page.getByRole('button', { name: '0', exact: true }).click();
    await page.getByRole('button', { name: 'Open' }).click();
    if (i < 5) {
      await expect(page.getByRole('alert')).toContainText(`${5 - i}`);
    }
  }

  await expect(page.getByRole('alert')).toContainText('PIN entry temporarily locked');
  await expect(page.getByRole('button', { name: 'Open' })).toBeDisabled();
});

test('C2 PIN unlock -> Patient Rx Card with Morning/Afternoon/Night slots, EN/Hindi toggle, and PDF download', async ({
  page,
}) => {
  let pdfHeaderPin: string | null = null;

  await page.route(`**/api/public/rx/${TOKEN}/meta`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        clinicName: 'Arogya Care Clinic',
        expired: false,
        lockedUntil: null,
        language: 'en',
      }),
    });
  });

  await page.route(`**/api/public/rx/${TOKEN}/verify`, async (route) => {
    const body = route.request().postDataJSON() as { pin?: string };
    if (body.pin === '1978') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          prescription: SAMPLE_PRESCRIPTION,
          pdfPath: `/api/public/rx/${TOKEN}/pdf`,
        }),
      });
    } else {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, code: 'INVALID_PIN', attemptsRemaining: 4 }),
      });
    }
  });

  await page.route(`**/api/public/rx/${TOKEN}/pdf`, async (route) => {
    pdfHeaderPin = route.request().headers()['x-rx-pin'] ?? null;
    await route.fulfill({
      status: 200,
      contentType: 'application/pdf',
      body: Buffer.from('%PDF-1.4\n%%EOF\n'),
    });
  });

  await page.goto(`/p/rx/${TOKEN}`);
  await expect(page.getByText('Arogya Care Clinic')).toBeVisible();
  await page.screenshot({ path: 'test-results/T-024-c2-pin.png', fullPage: false });

  // Enter valid PIN 1978 via tactile keypad.
  for (const digit of ['1', '9', '7', '8']) {
    await page.getByRole('button', { name: digit, exact: true }).click();
  }
  await page.getByRole('button', { name: 'Open' }).click();

  // Unlocked Patient Rx Card in English.
  await expect(page.getByRole('heading', { name: 'Ramesh Verma · 48M' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '1. Dolo 650' })).toBeVisible();
  await expect(page.getByText('1 Morning').first()).toBeVisible();
  await expect(page.getByText('1 Afternoon').first()).toBeVisible();
  await expect(page.getByText('1 Night').first()).toBeVisible();
  await expect(page.getByText('Take after food · For 5 days')).toBeVisible();
  await page.screenshot({ path: 'test-results/T-024-c2-card.png', fullPage: true });

  // Switch to Hindi (strictly one language at a time).
  await page.getByLabel('Prescription language').selectOption('hi');
  await expect(page.getByText('1 सुबह').first()).toBeVisible();
  await expect(page.getByText('खाना खाने के बाद लें · 5 दिन तक')).toBeVisible();
  await expect(page.getByText('Take after food · For 5 days')).toHaveCount(0);

  // Switch back to English and trigger Download Official PDF.
  await page.getByLabel('Prescription language').selectOption('en');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Official PDF' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('prescription-v1.pdf');
  expect(pdfHeaderPin).toBe('1978');
});
