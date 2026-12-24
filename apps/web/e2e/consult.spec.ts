import { expect, test } from '@playwright/test';
import { ENCOUNTER_ID, mockConsultApi } from './consult-harness';
import { fakeServer } from './scribe-harness';

// T-022: Consultation workspace A2 (/consult) with flags, hover quotes, approve-blocking,
// ambient-scribe slot, and manual fallback when dock is OFF.
test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});

test.describe('Consultation Workspace A2 (T-022)', () => {
  test('draft states -> resolve null dose + ungrounded + allergy override -> approve succeeds + Stitch screenshot', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const externalFonts: string[] = [];
    page.on('request', (req) => {
      const u = req.url();
      if (u.includes('fonts.googleapis.com') || u.includes('fonts.gstatic.com')) {
        externalFonts.push(u);
      }
    });

    const api = await mockConsultApi(page, { enabledDocks: ['ambient-scribe'] });
    await page.goto(`/consult/${ENCOUNTER_ID}?docks=ambient-scribe`);

    // Patient header, queue popover, and zero anti-clutter tokens
    await expect(page.getByRole('heading', { name: 'Test Ramesh Verma · 48M' })).toBeVisible();
    await expect(page.getByText('Allergy: Penicillin')).toBeVisible();
    await expect(page.getByText('BP 140/90 · 100.2°F · 72kg')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Recording' })).toBeVisible();
    await expect(page.locator('text=slot:')).toHaveCount(0);
    await expect(page.locator('text=Verified')).toHaveCount(0);

    // Screenshot of blocked A2 state for Stitch comparison
    await page.screenshot({ path: 'test-results/consult-a2.png', fullPage: false });

    // Queue popover opens and lists waiting patient
    await page.getByRole('button', { name: 'Queue (2)' }).click();
    await expect(page.getByText('Test Sunita Deshmukh · 58F')).toBeVisible();
    await page.getByRole('button', { name: 'Queue (2)' }).click();

    // The words behind each line are one tab away
    await page.getByRole('tab', { name: 'What was said' }).click();
    await expect(page.getByRole('tabpanel')).toContainText(
      'Dolo 650 subah dopahar raat paanch din',
    );
    await page.getByRole('tab', { name: 'Prescription' }).click();

    // Approve button is blocked initially
    const approveBtn = page.getByRole('button', { name: 'Approve, Print & Send' });
    await expect(approveBtn).toBeDisabled();
    await expect(
      page.getByText('1 missing dose · 1 unconfirmed medicine · 1 allergy alert'),
    ).toBeVisible();

    // 1. Resolve null dose via 1-tap Select dose popover
    await page.locator('[data-missing-field="dose"]').selectOption('1 tablet');

    // 2. Pick AMBER candidate
    await page.getByRole('button', { name: 'Azee', exact: true }).click();
    await page.getByRole('button', { name: /Azee 500 Tab/ }).click();

    // 3. Confirm RED ungrounded row
    await page.getByRole('button', { name: 'Keep', exact: true }).click();

    // 4. Provide Penicillin allergy override reason
    await page
      .getByLabel('Reason to keep it')
      .fill('Patient tolerated oral amoxicillin previously');
    await page.getByRole('button', { name: 'Confirm override' }).click();

    // Now Approve is enabled!
    await expect(approveBtn).toBeEnabled();
    await approveBtn.click();

    await expect(page.getByText('Prescription v1 approved & saved')).toBeVisible();
    expect(api.getApprovedCount()).toBe(1);

    // Language switcher renders strictly one language at a time
    await page.getByLabel('Prescription language').selectOption('hi');
    await expect(page.locator('article[data-rx-lang="hi"]')).toContainText('दवाइयाँ');
    await page.getByLabel('Prescription language').selectOption('en');
    await expect(page.locator('article[data-rx-lang="en"]')).toContainText('Rx');

    expect(externalFonts).toEqual([]);
  });

  test('works without ambient-scribe dock via manual entry + typeahead', async ({ page }) => {
    const api = await mockConsultApi(page, { enabledDocks: [], empty: true });
    await page.goto(`/consult/${ENCOUNTER_ID}`);

    await expect(page.getByRole('heading', { name: 'Test Ramesh Verma · 48M' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Recording' })).toHaveCount(0);

    // Add medicine from drug master typeahead
    await page.getByLabel('Add medicine').fill('Dolo');
    await page
      .getByRole('option', { name: /Dolo 650/ })
      .first()
      .click();

    const approveBtn = page.getByRole('button', { name: 'Approve, Print & Send' });
    await expect(approveBtn).toBeDisabled();

    // Resolve dose, frequency, days
    await page.locator('[data-missing-field="dose"]').selectOption('1 tablet');
    await page.locator('[data-missing-field="frequency"]').selectOption('1-1-1');
    await page.locator('[data-missing-field="duration"]').selectOption('5 days');

    await expect(approveBtn).toBeEnabled();
    await approveBtn.click();
    await expect(page.getByText('Prescription v1 approved & saved')).toBeVisible();
    expect(api.getApprovedCount()).toBe(1);
  });

  test('ambient-scribe slot records with fake mic, extracts draft into consult, and wipes audio', async ({
    page,
  }) => {
    const srv = fakeServer(page);
    await mockConsultApi(page, { enabledDocks: ['ambient-scribe'], empty: true });
    await page.goto(`/consult/${ENCOUNTER_ID}?docks=ambient-scribe&scribe_vad=off`);

    await page.getByRole('button', { name: 'Start Recording' }).click();
    await page.waitForTimeout(1_400);
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect.poll(async () => (await srv.storage.list('scribe-audio/')).length).toBe(1);

    await page.getByRole('button', { name: 'Stop and write' }).click();
    // Mock extractor populates Dolo 650 into the consult workspace & live Rx preview
    await expect(page.getByText('Dolo 650').first()).toBeVisible();
    await expect(page.locator('article[data-rx-lang="en"]')).toContainText('Dolo 650');
    expect(await srv.storage.list('scribe-audio/')).toEqual([]);
  });
});
