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
  await expect(page.getByRole('img', { name: 'QR code for self check-in' })).toBeVisible();

  const hasOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(hasOverflow).toBe(false);
  expect(externalRequests).toEqual([]);
});

test('multi-doctor TV board shows all active cabins in a grid', async ({ page }) => {
  const board = {
    ok: true,
    deviceCode: DEVICE_CODE,
    clinic: {
      name: 'Multi-Doc Clinic',
      slug: 'multi-doc',
      cabinLabel: 'Main Hall',
      doctorDisplay: null,
    },
    settings: {
      showPatientName: false,
      showQrFooter: false,
      qrCheckinPath: null,
      tokenPrefix: 'A',
    },
    nowServing: {
      token: 'A-10',
      tokenNumber: 10,
      displayName: null,
      doctorName: 'Dr. One',
      cabinLabel: 'Cabin 1',
    },
    nowServingList: [
      {
        token: 'A-10',
        tokenNumber: 10,
        displayName: null,
        doctorName: 'Dr. One',
        cabinLabel: 'Cabin 1',
      },
      {
        token: 'A-12',
        tokenNumber: 12,
        displayName: null,
        doctorName: 'Dr. Two',
        cabinLabel: 'Cabin 2',
      },
    ],
    nextTokens: [
      {
        token: 'A-13',
        tokenNumber: 13,
        displayName: null,
        doctorName: 'Dr. Two',
        cabinLabel: 'Cabin 2',
      },
    ],
  };

  await page.route(`**/api/public/tv/${DEVICE_CODE}`, (route) => route.fulfill({ json: board }));
  await page.route(`**/api/public/tv/${DEVICE_CODE}/stream`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream; charset=utf-8',
      body: 'retry: 3000\n\n',
    }),
  );

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`/p/tv/${DEVICE_CODE}`);

  await expect(page.getByTestId('now-serving-grid')).toBeVisible();
  await expect(page.getByText('Dr. One · Cabin 1')).toBeVisible();
  await expect(page.getByText('Dr. Two · Cabin 2').first()).toBeVisible();
});

test('a called token rolls over in place, and only the new number is left', async ({ page }) => {
  let token = 9;
  await page.route(`**/api/public/tv/${DEVICE_CODE}`, (route) =>
    route.fulfill({
      json: {
        ok: true,
        deviceCode: DEVICE_CODE,
        clinic: { name: 'Test Clinic', slug: null, cabinLabel: 'Cabin 1', doctorDisplay: null },
        settings: {
          showPatientName: false,
          showQrFooter: false,
          qrCheckinPath: null,
          tokenPrefix: 'A',
        },
        nowServing: {
          token: `A-${String(token).padStart(2, '0')}`,
          tokenNumber: token,
          displayName: null,
          cabinLabel: 'Cabin 1',
        },
        nextTokens: [],
      },
    }),
  );
  let call = () => {};
  const called = new Promise<void>((done) => (call = done));
  await page.route(`**/api/public/tv/${DEVICE_CODE}/stream`, async (route) => {
    await called;
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream; charset=utf-8',
      body: 'event: queue.updated\ndata: {}\n\n',
    });
  });
  await page.goto(`/p/tv/${DEVICE_CODE}`);
  const now = page.getByTestId('now-serving-token');
  await expect(now).toHaveText('A-09');
  const place = await now.boundingBox();
  token = 10;
  call();
  // While it rolls, the moving copy is hidden from screen readers and the real text is there.
  await expect(now.locator('[aria-hidden]').first()).toBeAttached();
  await expect(now.locator('span').first().locator('span').first()).toHaveText('A-10');
  await expect(now).toHaveText('A-10');
  await expect(now.locator('[aria-hidden]')).toHaveCount(0);
  expect((await now.boundingBox())?.y).toBe(place?.y);
});
