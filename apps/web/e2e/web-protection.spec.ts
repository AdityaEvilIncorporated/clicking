import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildSite, serveSite, type Site } from './built-sites';
import { ENCOUNTER_ID, mockConsultApi } from './consult-harness';
import { fakeServer, silentWav } from './scribe-harness';
import { expect, test, type Page } from './signed-in';

/*
 * T-059: the three built sites under their own page rules (apps/<site>/public/_headers). Whatever
 * the rules stop shows up in `stopped`, so a page that needs something new fails here, not in a
 * clinic. Everything is made up; the API is answered in the browser.
 */
test.describe.configure({ mode: 'default' });
test.use({
  // The full browser: the small one that Playwright uses by default has no PDF viewer.
  channel: 'chromium',
  permissions: ['microphone'],
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${silentWav()}`,
    ],
  },
});

const SITES: readonly Site[] = ['web', 'admin', 'public'];
const sites = {} as Record<Site, string>;
const servers: Server[] = [];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  for (const site of SITES) {
    const { url, server } = await serveSite(await buildSite(site));
    sites[site] = url;
    servers.push(server);
  }
});
test.afterAll(() => {
  for (const server of servers) server.close();
});

/** What the page rules stopped, in the page and in every frame. */
function watch(page: Page): string[] {
  const stopped: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy|Permissions[- ]Policy|violates/i.test(m.text())) {
      stopped.push(m.text());
    }
  });
  page.on('pageerror', (e) => stopped.push(e.message));
  return stopped;
}

const PAGES: Record<Site, readonly string[]> = {
  web: [
    '/login',
    '/onboarding',
    '/reception',
    '/consult',
    '/patients',
    '/settings',
    '/overview',
    '/docks',
    '/ui-kit',
  ],
  admin: [
    '/login',
    '/',
    '/clinics',
    '/requests',
    '/payments',
    '/catalog',
    '/system',
    '/safety',
    '/team',
    '/history',
  ],
  public: ['/', '/privacy', '/p/rx/x', '/p/checkin/x', '/p/book/x'],
};

for (const site of SITES) {
  test(`${site}: every page sends the headers and keeps to them`, async ({ page }) => {
    const stopped = watch(page);
    await page.route('**/api/admin/whoami', (route) =>
      route.fulfill({ json: { ok: true, userId: 'admin-1', twoFactor: true } }),
    );
    for (const path of PAGES[site]) {
      const res = await page.goto(sites[site] + path);
      const headers = res?.headers() ?? {};
      const csp = headers['content-security-policy'] ?? '';
      expect(csp).toContain("frame-ancestors 'none'");
      expect(/script-src ([^;]*)/.exec(csp)?.[1]).not.toMatch(/'unsafe-inline'|'unsafe-eval'|http/);
      expect(headers['x-content-type-options']).toBe('nosniff');
      await expect(page.locator('#root > *').first()).toBeVisible();
      await page.waitForLoadState('networkidle');
    }
    expect(stopped).toEqual([]);
  });
}

test('what the rules forbid does not run, and only the clinic site may use the microphone', async ({
  page,
}) => {
  for (const site of SITES) {
    await page.goto(`${sites[site]}/`);
    const result = await page.evaluate(async () => {
      const script = document.createElement('script');
      script.textContent = 'window.injected = true';
      document.body.append(script);
      const outside = await fetch('https://example.com/').then(
        () => 'sent',
        () => 'stopped',
      );
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: true }).then(
        () => 'on',
        () => 'off',
      );
      return { injected: 'injected' in window, outside, microphone };
    });
    expect(result, site).toEqual({
      injected: false,
      outside: 'stopped',
      microphone: site === 'web' ? 'on' : 'off',
    });
  }
  // No other page can show one of ours in a frame.
  await page.goto('about:blank');
  await page.setContent(`<iframe src="${sites.web}/login"></iframe>`);
  await page.waitForTimeout(1_000);
  await expect(page.frameLocator('iframe').locator('#root')).toHaveCount(0);
});

test('public booking embed route allows framing while standalone booking stays locked', async ({
  page,
}) => {
  const normal = await page.goto(`${sites.public}/p/book/x`);
  const normalHeaders = normal?.headers() ?? {};
  expect(normalHeaders['content-security-policy'] ?? '').toContain("frame-ancestors 'none'");
  expect(normalHeaders['x-frame-options']).toBe('DENY');

  const embed = await page.goto(`${sites.public}/p/embed/book/x`);
  const embedHeaders = embed?.headers() ?? {};
  expect(embedHeaders['content-security-policy'] ?? '').toContain('frame-ancestors https:');
  expect(embedHeaders['content-security-policy'] ?? '').not.toContain("frame-ancestors 'none'");
  expect(embedHeaders['x-frame-options']).toBeUndefined();

  const host = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><html><body><iframe src="${sites.public}/p/embed/book/x"></iframe></body></html>`,
    );
  });
  await new Promise<void>((done) => host.listen(0, 'localhost', done));
  try {
    const port = (host.address() as AddressInfo).port;
    await page.goto(`http://localhost:${port}/`);
    await expect(page.frameLocator('iframe').locator('#root > *').first()).toBeVisible();
  } finally {
    await new Promise<void>((done) => host.close(() => done()));
  }
});

test('the TV shows the queue and follows it live', async ({ page }) => {
  const stopped = watch(page);
  const code = 'tv-000000000000400080000000000000a1-demo0001';
  const board = (token: number) => ({
    ok: true,
    deviceCode: code,
    clinic: { name: 'Test Clinic', slug: 'test', cabinLabel: 'Cabin 1', doctorDisplay: 'Dr. Test' },
    settings: {
      showPatientName: false,
      showQrFooter: true,
      qrCheckinPath: '/p/checkin/test',
      tokenPrefix: 'A',
    },
    nowServing: {
      token: `A-${token}`,
      tokenNumber: token,
      displayName: null,
      cabinLabel: 'Cabin 1',
    },
    nextTokens: [],
  });
  await page.route(`**/api/public/tv/${code}`, (route) => route.fulfill({ json: board(14) }));
  await page.route(`**/api/public/tv/${code}/stream`, (route) =>
    route.fulfill({
      contentType: 'text/event-stream; charset=utf-8',
      body: `retry: 3000\n\nid: 1\nevent: board.snapshot\ndata: ${JSON.stringify(board(15))}\n\n`,
    }),
  );
  await page.goto(`${sites.public}/p/tv/${code}`);
  await expect(page.getByTestId('now-serving-token')).toHaveText('A-15');
  expect(stopped).toEqual([]);
});

test('recording: the microphone, the encrypted pieces and the speech detector work', async ({
  page,
}) => {
  const stopped = watch(page);
  const srv = fakeServer(page);
  await mockConsultApi(page, { enabledDocks: ['ambient-scribe'], empty: true });
  await page.goto(`${sites.web}/consult/${ENCOUNTER_ID}`);
  await page.getByRole('button', { name: 'Start Recording' }).click();
  await expect(page.getByText('Listening')).toBeVisible();
  await expect(page.locator('[data-scribe-vad="on"]')).toBeAttached({ timeout: 60_000 });
  await page.waitForTimeout(1_500);
  await page.getByRole('button', { name: 'Stop and write' }).click();
  // The fake microphone is silent, and the detector notices.
  await expect(page.getByText('No speech was picked up.', { exact: false })).toBeVisible({
    timeout: 20_000,
  });
  expect(srv.net.chunkPosts).toBe(0);
  expect(stopped).toEqual([]);
});

test('the PDF is made in the browser and opens for printing', async ({ page }) => {
  const stopped = watch(page);
  // Says so when the print window is asked for, in whichever frame.
  await page.addInitScript(() => {
    window.print = () => console.warn(`print asked in ${location.protocol}`);
  });
  const prints: string[] = [];
  page.on('console', (m) => {
    if (m.text().startsWith('print asked')) prints.push(m.text());
  });
  await mockConsultApi(page, { enabledDocks: [], empty: true });
  let pdf = '';
  await page.route('**/api/rx/*/pdf', (route) => {
    pdf = (route.request().postDataJSON() as { pdfBase64: string }).pdfBase64;
    return route.fulfill({ status: 201, json: { ok: true, already_stored: false } });
  });
  await page.goto(`${sites.web}/consult/${ENCOUNTER_ID}`);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect.poll(() => Buffer.from(pdf, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
  await page.getByRole('button', { name: 'Print PDF' }).click();
  await expect.poll(() => prints).toContain('print asked in blob:');
  expect(stopped).toEqual([]);
});
