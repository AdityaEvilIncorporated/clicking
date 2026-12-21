import { expect, test } from '@playwright/test';

const DEVICE_CODE = 'tv-000000000000400080000000000000a1-demo0001';

test('C3 waiting-room TV board renders 16:9 Stitch layout and updates live via SSE', async ({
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

  const initialBoard = {
    ok: true,
    deviceCode: DEVICE_CODE,
    clinic: {
      name: 'Arogya Care Clinic',
      slug: 'arogya-care-clinic',
      cabinLabel: 'Cabin 1',
      doctorDisplay: 'Dr. Ananya Sharma',
    },
    settings: {
      showPatientName: false,
      showQrFooter: true,
      qrCheckinPath: '/p/checkin/arogya-care-clinic',
      tokenPrefix: 'A',
    },
    nowServing: {
      token: 'A-14',
      tokenNumber: 14,
      displayName: null,
      cabinLabel: 'Cabin 1',
    },
    nextTokens: [
      { token: 'A-15', tokenNumber: 15, displayName: null },
      { token: 'A-16', tokenNumber: 16, displayName: null },
    ],
  };

  const updatedBoard = {
    ...initialBoard,
    nowServing: {
      token: 'A-15',
      tokenNumber: 15,
      displayName: null,
      cabinLabel: 'Cabin 1',
    },
    nextTokens: [{ token: 'A-16', tokenNumber: 16, displayName: null }],
  };

  await page.route(`**/api/public/tv/${DEVICE_CODE}`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(initialBoard),
    });
  });

  await page.route(`**/api/public/tv/${DEVICE_CODE}/stream`, async (route) => {
    const body = [
      'retry: 3000',
      '',
      'id: 1',
      'event: board.snapshot',
      `data: ${JSON.stringify(updatedBoard)}`,
      '',
      '',
    ].join('\n');
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream; charset=utf-8',
      body,
    });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`/p/tv/${DEVICE_CODE}`);

  await expect(page.getByRole('heading', { name: 'Arogya Care Clinic' })).toBeVisible();
  await expect(page.getByText('Dr. Ananya Sharma · Cabin 1')).toBeVisible();
  await expect(page.getByText('Now Serving')).toBeVisible();
  await expect(page.getByText('अब आपकी बारी है')).toBeVisible();
  await expect(page.getByTestId('now-serving-token')).toHaveText('A-15');
  await expect(page.getByText('A-16')).toBeVisible();
  await expect(page.getByText('QR: /p/checkin/arogya-care-clinic')).toBeVisible();

  const hasOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(hasOverflow).toBe(false);
  expect(externalRequests).toEqual([]);
});
