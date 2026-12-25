import { expect, test } from './signed-in';
import { fakeServer, idbCounts, phase, url } from './scribe-harness';

// T-020: capture with Chromium's fake microphone (a synthetic beep; no real audio). VAD is
// switched off with the dev-only ?scribe_vad=off, because a beep is not speech.
test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});

test.describe('fake microphone (beep), VAD off', () => {
  test('record → pause → finish: draft shown, audio gone from storage and IndexedDB', async ({
    page,
  }) => {
    const srv = fakeServer(page);
    await page.goto(url('&scribe_vad=off'));
    await page.getByRole('button', { name: 'Start Recording' }).click();
    await expect(phase(page)).toHaveAttribute('data-scribe-phase', 'recording');
    await expect(page.getByText('Listening')).toBeVisible();
    await page.waitForTimeout(1_500);
    await page.getByRole('button', { name: 'Pause' }).click(); // closes a segment
    await expect(page.getByText('Paused')).toBeVisible();
    await expect.poll(async () => (await srv.storage.list('scribe-audio/')).length).toBe(1);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForTimeout(1_000);
    await page.getByRole('button', { name: 'Stop and write' }).click();
    await expect(
      page.getByText('Draft ready: 1 medicine. The audio has been deleted.'),
    ).toBeVisible();
    expect(await srv.storage.list('scribe-audio/')).toEqual([]);
    expect(await idbCounts(page)).toEqual({ sessions: 0, chunks: 0 });
    expect(srv.store.audit.map((a) => a.metadata.reason)).toEqual(['extracted']);
    expect(srv.net.chunkPosts).toBeGreaterThanOrEqual(2);
  });

  test('offline: chunks wait encrypted in IndexedDB, survive a reload, upload when online', async ({
    page,
  }) => {
    const srv = fakeServer(page);
    srv.net.online = false;
    await page.goto(url('&scribe_vad=off'));
    await page.getByRole('button', { name: 'Start Recording' }).click();
    await page.waitForTimeout(1_200);
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect.poll(async () => (await idbCounts(page)).chunks).toBe(1);
    expect(await srv.storage.list('scribe-audio/')).toEqual([]);

    await page.reload();
    await expect(phase(page)).toHaveAttribute('data-scribe-phase', 'paused');
    srv.net.online = true;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(async () => (await idbCounts(page)).chunks, { timeout: 40_000 }).toBe(0);
    // One recording. A sign of life (`m-alive-…`, empty) may lie beside it.
    const kept = await srv.storage.list('scribe-audio/');
    expect(kept.filter((key) => !key.includes('/m-alive-'))).toHaveLength(1);

    await page.getByRole('button', { name: 'Stop and write' }).click();
    await expect(page.getByText(/Draft ready/)).toBeVisible();
    expect(await srv.storage.list('scribe-audio/')).toEqual([]);
    expect(await idbCounts(page)).toEqual({ sessions: 0, chunks: 0 });
  });

  test('cut off for too long: stops, deletes its part and says so in both languages', async ({
    page,
  }, testInfo) => {
    const srv = fakeServer(page);
    await page.clock.install();
    await page.goto(url('&scribe_vad=off'));
    await page.getByRole('button', { name: 'Start Recording' }).click();
    await page.waitForTimeout(1_200);
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect.poll(async () => (await srv.storage.list('scribe-audio/')).length).toBe(1);

    srv.net.online = false;
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForTimeout(1_000);
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect.poll(async () => (await idbCounts(page)).chunks).toBe(1);
    await expect(
      page.getByText(/It is sent if the internet is back within 3 minutes/),
    ).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('offline.png') });
    await page.clock.fastForward(180_000);
    await expect(phase(page)).toHaveAttribute('data-scribe-phase', 'paused');
    await page.clock.fastForward(20_000);

    await expect(page.getByText(/Start a new recording or type the prescription/)).toBeVisible();
    await expect(page.locator('[lang="hi"]')).toContainText('रिकॉर्डिंग मिटा दी गई');
    await page.screenshot({ path: testInfo.outputPath('cut-off.png') });
    await expect(page.getByText(/It is sent/)).toHaveCount(0);
    expect((await idbCounts(page)).chunks).toBe(0);

    srv.net.online = true;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.getByRole('button', { name: 'Start a new recording' }).click();
    await page.waitForTimeout(1_200);
    await page.getByRole('button', { name: 'Stop and write' }).click();
    await expect(page.getByText(/Draft ready/)).toBeVisible();
  });

  test('Discard wipes the server copy and the buffer at once', async ({ page }) => {
    const srv = fakeServer(page);
    await page.goto(url('&scribe_vad=off'));
    await page.getByRole('button', { name: 'Start Recording' }).click();
    await page.waitForTimeout(1_000);
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect.poll(async () => (await srv.storage.list('scribe-audio/')).length).toBe(1);
    await page.getByRole('button', { name: 'Discard' }).click();
    await expect(page.getByRole('button', { name: 'Start Recording' })).toBeVisible();
    expect(await srv.storage.list('scribe-audio/')).toEqual([]);
    expect(await idbCounts(page)).toEqual({ sessions: 0, chunks: 0 });
    expect(srv.store.audit.map((a) => a.metadata.reason)).toEqual(['discarded']);
  });
});

test.describe('microphone blocked', () => {
  test('says what to do and offers another try', async ({ page }) => {
    fakeServer(page);
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
    });
    await page.goto(url());
    await page.getByRole('button', { name: 'Start Recording' }).click();
    await expect(page.getByText('Microphone access is blocked.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(await idbCounts(page)).toEqual({ sessions: 0, chunks: 0 });
  });
});
