import { CONSENT_NOTICES } from '@clinic-os/schemas';
import { expect, test } from '@playwright/test';

test('home page: samples, contact dialog, no prices, zero external requests, phone width', async ({
  page,
}) => {
  const externalRequests: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (
      !url.startsWith('http://localhost:') &&
      !url.startsWith('http://127.0.0.1:') &&
      !url.startsWith('data:')
    ) {
      externalRequests.push(url);
    }
  });

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Clinic management and record keeping for small clinics' }),
  ).toBeVisible();
  await expect(page.getByText('Ramesh Verma · 48M')).toBeVisible();
  await page.getByRole('radio', { name: 'Acidity' }).click();
  await expect(page.getByText('Meena Iyer · 36F')).toBeVisible();
  await expect(page.getByText('1. Pan 40')).toBeVisible();
  await expect(page.getByText('₹')).toHaveCount(0);

  let contactPayload: Record<string, unknown> | null = null;
  await page.route('**/api/public/contact', async (route) => {
    contactPayload = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
    await route.fulfill({ status: 201, json: { ok: true, id: 'contact-1' } });
  });

  await page.getByRole('button', { name: 'Book a demo' }).click();
  const dialog = page.getByRole('dialog', { name: 'Contact us' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Your name').fill('Dr. Test Visitor');
  await dialog.getByLabel('Clinic name (optional)').fill('Sample Clinic');
  await dialog.getByLabel('Phone number').fill('+919000000001');
  await dialog.getByLabel('Topic').selectOption('pricing');
  await dialog.getByLabel('Message').fill('Please share pricing for two doctors.');
  await dialog.getByRole('button', { name: 'Send message' }).click();
  await expect(dialog.getByText('Message sent.')).toBeVisible();
  expect(contactPayload).toMatchObject({
    name: 'Dr. Test Visitor',
    clinic_name: 'Sample Clinic',
    phone: '+919000000001',
    category: 'pricing',
    message: 'Please share pricing for two doctors.',
  });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  expect(externalRequests).toEqual([]);
  await page.screenshot({ path: 'test-results/T-106-home-desktop.png', fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);
  await page.screenshot({ path: 'test-results/T-106-home-phone.png', fullPage: true });
});

test('C5 privacy card: single-language EN / हिन्दी toggle and lazy Devanagari font loading on 360px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });

  const devanagariRequests: string[] = [];
  const externalRequests: string[] = [];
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

  await page.goto('/p/privacy/arogya-care-clinic');

  // Initial English mode: zero Hindi body copy and zero Devanagari font requests
  await expect(page.getByText('Arogya Care Clinic')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Patient Privacy Promise' })).toBeVisible();
  await expect(page.getByText(CONSENT_NOTICES.en.ambient_recording)).toBeVisible();
  await expect(page.getByText('रोगी गोपनीयता आश्वासन')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/T-038-c5-privacy-en.png', fullPage: true });

  // Switch to Hindi mode: strictly Hindi copy, English copy gone
  await page.getByRole('button', { name: 'हिन्दी' }).click();
  await expect(page.getByRole('heading', { name: 'रोगी गोपनीयता आश्वासन' })).toBeVisible();
  await expect(page.getByText(CONSENT_NOTICES.hi.ambient_recording)).toBeVisible();
  await expect(page.getByText('Patient Privacy Promise')).toHaveCount(0);
  await expect(page.getByText(CONSENT_NOTICES.en.ambient_recording)).toHaveCount(0);

  // Confirm no horizontal overflow at 360px
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);
  await page.screenshot({ path: 'test-results/T-038-c5-privacy-hi.png', fullPage: true });

  // Wait briefly for lazy Devanagari font stylesheet/asset load and verify zero external requests
  await page.waitForTimeout(300);
  expect(devanagariRequests.length).toBeGreaterThan(0);
  expect(externalRequests).toEqual([]);
});
