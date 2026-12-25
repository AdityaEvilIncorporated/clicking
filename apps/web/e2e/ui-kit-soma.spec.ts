import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

async function open(page: Page) {
  await page.goto('/ui-kit');
  const kit = page.getByTestId('soma-kit');
  await expect(kit).toBeVisible();
  return kit;
}

/** Longest gap between frames around one press of "Call next", with the processor slowed 4x. */
async function longestFreeze(page: Page): Promise<number> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const gap = await page.evaluate(async () => {
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Call next',
    );
    if (!button) throw new Error('no Call next button');
    const frame = () => new Promise<number>((done) => requestAnimationFrame(done));
    let last = await frame();
    let longest = 0;
    button.click();
    for (let i = 0; i < 30; i += 1) {
      const now = await frame();
      longest = Math.max(longest, now - last);
      last = now;
    }
    return longest;
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  return gap;
}

test.describe('/ui-kit Soma look', () => {
  test('bundles its fonts, under 150 KB, and leaves Hindi alone', async ({ page }) => {
    const loaded: Promise<{ url: string; bytes: number }>[] = [];
    const outside: string[] = [];
    page.on('response', (res) => {
      const url = res.url();
      if (/fonts\.(googleapis|gstatic)\.com/.test(url)) outside.push(url);
      if (/(mukta|anek).*\.woff2?/.test(url)) {
        loaded.push(res.body().then((body) => ({ url, bytes: body.byteLength })));
      }
    });
    // The page doesn't read the API's refusals, and Chromium then never calls a `no-store` one done.
    await page.route(/:5173\/api\//, (route) => route.fulfill({ status: 401, json: {} }));
    await open(page);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForLoadState('networkidle');

    const fonts = await Promise.all(loaded);
    page.removeAllListeners('response');

    expect(outside).toEqual([]);
    expect(fonts.length).toBeGreaterThan(0);
    expect(fonts.filter((f) => f.url.includes('devanagari'))).toEqual([]);
    expect(fonts.reduce((sum, f) => sum + f.bytes, 0)).toBeLessThan(150 * 1024);

    // Hindi text brings its font, and only then.
    const hindi = page.waitForResponse((res) => /mukta-devanagari.*\.woff2/.test(res.url()));
    await page.evaluate(() => {
      const p = document.createElement('p');
      p.className = 'font-soma';
      p.textContent = 'नमस्ते';
      document.querySelector('[data-testid="soma-kit"]')?.append(p);
    });
    await hindi;
  });

  test('draws 20 rows, then 20 more, and moves only the new row', async ({ page }) => {
    const kit = await open(page);
    const rows = kit.getByRole('list', { name: 'Waiting patients' }).getByRole('listitem');
    await expect(rows).toHaveCount(20);
    await expect(kit.locator('li.soma-in')).toHaveCount(0);

    await kit.getByRole('button', { name: 'Call next' }).click();
    await expect(rows).toHaveCount(20);
    await expect(kit.locator('li.soma-in')).toHaveCount(1);
    await expect(rows.last()).toContainText('Test Person 21');

    await kit.getByRole('button', { name: 'Show 20 more' }).click();
    await expect(rows).toHaveCount(40);
  });

  test('works by keyboard: choice, tabs, switch and dialog', async ({ page }) => {
    const kit = await open(page);

    const cash = kit.getByRole('radio', { name: 'Cash' });
    await expect(cash).not.toBeChecked();
    await cash.focus();
    await page.keyboard.press('ArrowRight');
    await expect(kit.getByRole('radio', { name: 'UPI' })).toBeChecked();
    await expect(kit.getByRole('radio', { name: 'UPI' })).toBeFocused();

    await kit.getByRole('tab', { name: 'Waiting' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(kit.getByRole('table', { name: 'Bills to print' })).toBeVisible();

    const tv = kit.getByRole('switch', { name: 'Show TV board' });
    await tv.focus();
    await page.keyboard.press('Space');
    await expect(tv).toHaveText(/On$/);

    const opener = kit.getByRole('button', { name: 'Cancel token' }).first();
    await opener.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Cancel token A-12?' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });

  test('a busy button says so only after a moment', async ({ page }) => {
    const kit = await open(page);
    await kit.getByRole('button', { name: 'Give token' }).click();
    await expect(kit.getByRole('button', { name: 'Printing' })).toBeDisabled();
    await expect(kit.getByRole('button', { name: 'Give token' })).toBeEnabled();
  });

  test('menu is at the side on a computer and a row on a phone', async ({ page }) => {
    const kit = await open(page);
    const menu = kit.getByRole('navigation', { name: 'Primary clinic navigation' });
    await expect(menu).toHaveCSS('flex-direction', 'column');
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(menu).toHaveCSS('flex-direction', 'row');
    const box = await menu.getByRole('link', { name: 'Front desk' }).boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
  });

  test('bars follow the level and stop while the tab is hidden', async ({ page }) => {
    const kit = await open(page);
    const recording = kit.getByTestId('soma-recording');
    const bars = () =>
      recording.evaluate((el) =>
        [...el.querySelectorAll<HTMLElement>('[aria-hidden] > span')]
          .map((b) => b.style.transform)
          .join(),
      );
    const first = await bars();
    await expect.poll(bars).not.toBe(first);

    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(kit.locator('.soma-wait.soma-paused').first()).toBeAttached();
    const stopped = await bars();
    await page.waitForTimeout(300);
    expect(await bars()).toBe(stopped);
  });

  test('nothing moves with reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const kit = await open(page);
    for (const selector of ['.soma-wait', '.soma-slide', '.soma-in']) {
      await expect(kit.locator(selector).first()).toHaveCSS('animation-name', 'none');
    }
    const recording = kit.getByTestId('soma-recording');
    const transforms = () =>
      recording.evaluate((el) =>
        [...el.querySelectorAll<HTMLElement>('[aria-hidden] > span')]
          .map((b) => b.style.transform)
          .join(),
      );
    const before = await transforms();
    await page.waitForTimeout(300);
    expect(await transforms()).toBe(before);
    // The timer is information, not movement: it still counts.
    await expect(recording.getByRole('timer')).not.toHaveText('00:00');
  });
});

// Speed is measured on the built app, as people get it: React's development build is several
// times slower and would say little about a clinic's computer.
test.describe('/ui-kit Soma look, built app', () => {
  let url = '';
  let close: () => Promise<void> = async () => undefined;

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    const { build, preview } = await import('vite');
    const root = fileURLToPath(new URL('..', import.meta.url));
    const outDir = await mkdtemp(join(tmpdir(), 'soma-build-'));
    await build({ root, logLevel: 'error', build: { outDir } });
    const server = await preview({
      root,
      logLevel: 'error',
      build: { outDir },
      preview: { port: 0, strictPort: false },
    });
    url = server.resolvedUrls?.local[0] ?? '';
    close = async () => {
      await server.close();
      await rm(outDir, { recursive: true, force: true });
    };
  });

  test.afterAll(async () => close());

  // Time is counted in whole frames of 16.68 ms, so a stop of six frames reads 100.1.
  const SIX_FRAMES_MS = 101;

  test('never freezes over 100 ms when the first of 300 rows leaves', async ({ page }) => {
    await page.goto(`${url}ui-kit`);
    const kit = page.getByTestId('soma-kit');
    const rows = kit.getByRole('list', { name: 'Waiting patients' }).getByRole('listitem');
    await expect(rows).toHaveCount(20);

    // 300 waiting, 20 drawn (docs/DESIGN.md).
    expect(await longestFreeze(page)).toBeLessThan(SIX_FRAMES_MS);
    await expect(rows.first()).toContainText('Test Person 2');

    // And with every one of them drawn.
    const more = kit.getByRole('button', { name: 'Show 20 more' });
    for (let i = 0; i < 14; i += 1) await more.click();
    await expect(rows).toHaveCount(299);
    expect(await longestFreeze(page)).toBeLessThan(SIX_FRAMES_MS);
    await expect(rows).toHaveCount(298);
  });
});
