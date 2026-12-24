import { expect, test } from '@playwright/test';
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
    expect((await srv.storage.list('scribe-audio/')).length).toBe(1);

    await page.getByRole('button', { name: 'Stop and write' }).click();
    await expect(page.getByText(/Draft ready/)).toBeVisible();
    expect(await srv.storage.list('scribe-audio/')).toEqual([]);
    expect(await idbCounts(page)).toEqual({ sessions: 0, chunks: 0 });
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
