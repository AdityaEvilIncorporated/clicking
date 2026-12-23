import { expect, test } from '@playwright/test';

test('C1 landing page: interactive synthetic demo, dock configurator, zero external requests, and mobile layout', async ({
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

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');

  // Hero and initial synthetic Stitch C1 scenario
  await expect(
    page.getByRole('heading', {
      name: 'Talk naturally. Prescription printed & on WhatsApp in 10 seconds.',
    }),
  ).toBeVisible();
  await expect(page.getByText('Ramesh Verma · 48M')).toBeVisible();
  await expect(page.getByText('1. Dolo 650')).toBeVisible();
  await expect(page.getByTestId('calc-price')).toHaveText('₹2,499 / mo');

  // Switch scenario inside the interactive preview
  await page.getByRole('tab', { name: 'Acidity' }).click();
  await expect(page.getByText('Meena Iyer · 36F')).toBeVisible();
  await expect(page.getByText('1. Pan 40')).toBeVisible();

  // Trigger CTA demo preview
  await page.getByRole('button', { name: 'Try Live Hinglish Demo' }).click();
  await expect(page.getByText('Arjun Nair · 29M')).toBeVisible();
  await expect(page.getByText('1. Montair LC')).toBeVisible();

  // Configurator toggles recalculate price live
  await page.getByRole('checkbox', { name: /Mini Pharmacy/ }).check();
  await expect(page.getByTestId('calc-price')).toHaveText('₹3,099 / mo');
  await page.getByRole('checkbox', { name: /Lab Lite/ }).check();
  await expect(page.getByTestId('calc-price')).toHaveText('₹3,599 / mo');
  await page.getByRole('checkbox', { name: /Reception Queue/ }).uncheck();
  await expect(page.getByTestId('calc-price')).toHaveText('₹2,599 / mo');

  // WhatsApp Demo dialog opens cleanly with updated price
  await page.getByRole('button', { name: 'Book WhatsApp Demo' }).click();
  const dialog = page.getByRole('dialog', { name: 'Book WhatsApp Demo' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('₹2,599 / mo')).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await expect(dialog).toBeHidden();

  // Zero external CDN/font/AI requests
  expect(externalRequests).toEqual([]);

  await page.screenshot({ path: 'test-results/T-038-c1-desktop.png', fullPage: true });

  // Mobile 360px overflow check
  await page.setViewportSize({ width: 360, height: 800 });
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);
  await page.screenshot({ path: 'test-results/T-038-c1-mobile.png', fullPage: true });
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
  await expect(
    page.getByText('Consultation audio is automatically deleted within 5 minutes.'),
  ).toBeVisible();
  await expect(page.getByText('रोगी गोपनीयता आश्वासन')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/T-038-c5-privacy-en.png', fullPage: true });

  // Switch to Hindi mode: strictly Hindi copy, English copy gone
  await page.getByRole('button', { name: 'हिन्दी' }).click();
  await expect(page.getByRole('heading', { name: 'रोगी गोपनीयता आश्वासन' })).toBeVisible();
  await expect(page.getByText('परामर्श ऑडियो 5 मिनट के भीतर स्वतः हटा दिया जाता है।')).toBeVisible();
  await expect(page.getByText('Patient Privacy Promise')).toHaveCount(0);
  await expect(
    page.getByText('Consultation audio is automatically deleted within 5 minutes.'),
  ).toHaveCount(0);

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
