import { expect, test } from '@playwright/test';
import { fakeServer, idbCounts, phase, silentWav, url } from './scribe-harness';

// T-020: the real Silero VAD in Chromium, fed a generated silent WAV as the fake microphone.
test.use({
  permissions: ['microphone'],
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${silentWav()}`,
    ],
  },
});

test.describe('Silero VAD on a silent fake microphone', () => {
  test('loads the self-hosted model (no CDN) and trims silence before upload', async ({ page }) => {
    const srv = fakeServer(page);
    const foreign: string[] = [];
    page.on('request', (r) => {
      if (
        !r.url().startsWith('http://localhost:5173/') &&
        !r.url().startsWith('blob:') &&
        !r.url().startsWith('data:')
      ) {
        foreign.push(new URL(r.url()).host);
      }
    });
    await page.goto(url());
    await page.getByRole('button', { name: 'Start Recording' }).click();
    await expect(phase(page)).toHaveAttribute('data-scribe-vad', 'on', { timeout: 60_000 });
    await page.waitForTimeout(1_500);
    await page.getByRole('button', { name: 'Finish' }).click();
    await expect(page.getByText('No speech was picked up.', { exact: false })).toBeVisible({
      timeout: 20_000,
    });
    expect(Number(await phase(page).getAttribute('data-scribe-trimmed'))).toBeGreaterThanOrEqual(1);
    expect(srv.net.chunkPosts).toBe(0);
    expect(await srv.storage.list('scribe-audio/')).toEqual([]);
    expect(await idbCounts(page)).toEqual({ sessions: 0, chunks: 0 });
    expect(foreign).toEqual([]);
  });
});
