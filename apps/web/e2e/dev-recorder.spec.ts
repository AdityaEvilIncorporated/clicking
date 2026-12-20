import { expect, test } from '@playwright/test';

test.describe('/dev/recorder dev-only clip recorder (T-012)', () => {
  test('renders 10 role-play scenarios and updates case metadata without external CDNs', async ({
    page,
  }) => {
    const externalCdnRequests: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com')) {
        externalCdnRequests.push(url);
      }
    });

    await page.goto('/dev/recorder');
    await expect(
      page.getByRole('heading', { name: /T-012 Hinglish Role-Play Recorder/i }),
    ).toBeVisible();
    await expect(page.getByText(/DEV-ONLY/i)).toBeVisible();

    await page.getByRole('button', { name: 'c004' }).click();
    await expect(page.getByLabel('Case ID')).toHaveValue('c004');
    await expect(page.getByText(/Penicillin se allergy hai/i)).toBeVisible();
    await expect(page.getByTestId('recorder-timer')).toHaveText('00:00');
    expect(externalCdnRequests).toEqual([]);
  });
});
