import { expect, test, type Page } from '@playwright/test';
import { ENCOUNTER_ID, mockConsultApi } from './consult-harness';
import { barRange, fakeServer } from './scribe-harness';

/*
 * T-101: a recording on a computer slowed 4 times, with the bars and the timer moving, must lose no
 * audio. Every uploaded piece is decoded again and its length compared with the recorded time.
 * 25 seconds here; T101_RECORD_SECONDS=1200 runs the full 20 minutes (result in the T-101 report).
 */
const SECONDS = Number(process.env.T101_RECORD_SECONDS ?? 25);
test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});

async function record(page: Page) {
  const pieces: Buffer[] = [];
  fakeServer(page);
  await mockConsultApi(page, { enabledDocks: ['ambient-scribe'], empty: true });
  page.on('request', (r) => {
    const body =
      r.url().endsWith('/chunks') || r.url().includes('/chunks?') ? r.postDataBuffer() : null;
    if (body) pieces.push(body);
  });
  await page.goto(`/consult/${ENCOUNTER_ID}?docks=ambient-scribe&scribe_vad=off`);
  await page.getByRole('button', { name: 'Start Recording' }).click();
  await expect(page.getByText('Listening')).toBeVisible();
  return { pieces };
}

test(`no audio is lost in ${SECONDS} s on a computer slowed 4 times`, async ({ page }) => {
  test.setTimeout((SECONDS + 240) * 1000);
  const cdp = await page.context().newCDPSession(page);
  const { pieces } = await record(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  const range = await barRange(page);
  expect(range.bars).toBeGreaterThan(10);
  expect(range.max - range.min).toBeGreaterThan(0.15); // the bars follow the beeps
  const timer = page.getByRole('timer');
  const seconds = async () => {
    const [m = 0, s = 0] = ((await timer.textContent()) ?? '').split(':').map(Number);
    return m * 60 + s;
  };
  await expect
    .poll(seconds, { timeout: (SECONDS + 60) * 1000, intervals: [1000] })
    .toBeGreaterThanOrEqual(SECONDS);
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByText('Paused')).toBeVisible();
  const recorded = await seconds();
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await page.getByRole('button', { name: 'Stop and write' }).click();
  await expect(page.getByText(/Draft ready/)).toBeVisible({ timeout: 60_000 });

  let decoded = 0;
  for (const piece of pieces) {
    decoded += await page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const audio = await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(bytes.buffer);
      return audio.duration;
    }, piece.toString('base64'));
  }
  test.info().annotations.push({
    type: 'audio',
    description: `Recorded ${recorded} s, decoded ${decoded.toFixed(2)} s from ${pieces.length} pieces`,
  });
  // The timer shows whole seconds; each join may cost at most 50 ms.
  expect(decoded).toBeGreaterThan(recorded - 0.3 - pieces.length * 0.05);
});
