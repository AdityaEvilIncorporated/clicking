import { expect, test } from '@playwright/test';

test.describe('/ui-kit demo page', () => {
  test('renders every component cleanly with zero external font/icon CDN calls', async ({
    page,
  }) => {
    const externalCdnRequests: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com')) {
        externalCdnRequests.push(url);
      }
    });

    await page.goto('/ui-kit');
    await expect(
      page.getByRole('heading', { name: 'States, Motion & Loading Kit' }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Active Recording Bar' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Approve Micro-Feedback' })).toBeVisible();
    await expect(page.getByRole('heading', { name: /AI Extracting Skeleton/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Queue & Patients Skeleton' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Offline Hairline Bar' })).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Mini Pharmacy is not active' }),
    ).toBeVisible();
    await expect(page.getByText('No patients waiting')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Microphone access blocked' }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Live Clinic Sidebar Preview' }),
    ).toBeVisible();

    expect(externalCdnRequests).toEqual([]);
  });

  test('skeleton-to-populated transitions cause zero layout shift (CLS = 0)', async ({ page }) => {
    await page.goto('/ui-kit');

    const consultCard = page.getByTestId('consult-skeleton-card');
    const beforeConsultBox = await consultCard.boundingBox();
    expect(beforeConsultBox).not.toBeNull();

    await page.getByTestId('toggle-extract-state').click();
    await expect(consultCard.getByText('Dolo 650 Tab')).toBeVisible();
    await expect(consultCard.getByRole('button', { name: 'Select dose' })).toBeVisible();

    const afterConsultBox = await consultCard.boundingBox();
    expect(afterConsultBox).not.toBeNull();
    expect(Math.abs((afterConsultBox?.height ?? 0) - (beforeConsultBox?.height ?? 0))).toBeLessThanOrEqual(
      1,
    );

    const queueCard = page.getByTestId('queue-skeleton-card');
    const beforeQueueBox = await queueCard.boundingBox();
    expect(beforeQueueBox).not.toBeNull();

    await page.getByTestId('toggle-queue-state').click();
    await expect(page.getByText('Synthetic Patient A')).toBeVisible();

    const afterQueueBox = await queueCard.boundingBox();
    expect(afterQueueBox).not.toBeNull();
    expect(Math.abs((afterQueueBox?.height ?? 0) - (beforeQueueBox?.height ?? 0))).toBeLessThanOrEqual(
      1,
    );
  });

  test('respects prefers-reduced-motion: reduce by disabling CSS animations', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/ui-kit');

    const animations = await page.evaluate(() => {
      const dot = document.querySelector('.anim-breathe');
      const wave = document.querySelector('.anim-wave');
      const shimmer = document.querySelector('.shimmer-box');
      return {
        dot: dot ? getComputedStyle(dot).animationName : null,
        wave: wave ? getComputedStyle(wave).animationName : null,
        shimmerAfter: shimmer ? getComputedStyle(shimmer, '::after').animationName : null,
      };
    });

    expect(animations.dot).toBe('none');
    expect(animations.wave).toBe('none');
    expect(animations.shimmerAfter).toBe('none');
  });

  test('interactive Approve micro-feedback and DockToggleSwitch update LiveSidebarPreview', async ({
    page,
  }) => {
    await page.goto('/ui-kit');

    await page.getByRole('button', { name: 'Replay Micro-Feedback' }).click();
    const approveBtn = page.getByRole('button', { name: 'Approve, Print & Send' });
    await expect(approveBtn).toBeVisible();
    await approveBtn.click();
    await expect(page.getByRole('button', { name: 'Approved' })).toBeVisible();
    await expect(page.getByText(/Printed & sent on WhatsApp/)).toBeVisible();

    const tvSwitch = page.getByRole('switch', { name: 'Waiting Room TV' });
    await expect(tvSwitch).toHaveAttribute('aria-checked', 'false');
    await expect(page.locator('[data-dock-item="tv"]')).toHaveCount(0);

    await tvSwitch.click();
    await expect(tvSwitch).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('[data-dock-item="tv"]')).toBeVisible();
  });
});
