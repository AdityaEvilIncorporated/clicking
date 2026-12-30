import { expect, test, type Browser, type Page } from '@playwright/test';

/*
 * T-134: one visit from the desk to the patient's phone, with a receptionist and a doctor signed in
 * as two accounts, on the real API and both databases. Nothing is mocked. Needs the seeded dev
 * databases, the API with APP_ENV=test and AUTH_OTP_PROVIDER=test, and PUBLIC_ORIGIN set to
 * http://localhost:5175:
 *   E2E_LIVE_DB=1 pnpm exec playwright test apps/web/e2e/visit-handover.spec.ts --project=web
 */
test.skip(process.env.E2E_LIVE_DB !== '1', 'needs the local API and databases (E2E_LIVE_DB=1)');

// The browser that has a PDF viewer: the default test browser downloads PDFs instead.
test.use({ channel: 'chromium' });

const PUBLIC_SITE = 'http://localhost:5175';
const SHOTS = process.env.E2E_SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

interface Seen {
  /** Files handed to a print frame, as base64. */
  files: string[];
  /** How often each kind of window was asked to print. */
  pagePrints: number;
  framePrints: number;
  opened: string[];
}
const seen = (page: Page) => page.evaluate(() => (window as unknown as { seen: Seen }).seen);

async function signIn(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext({
    baseURL: 'http://localhost:5173',
    viewport: { width: 1366, height: 768 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  // Watches printing and what would leave for WhatsApp. The app itself runs as it is.
  await page.addInitScript(() => {
    const isFrame = window.top !== window;
    const top = window.top as unknown as { seen: Seen };
    if (!isFrame) top.seen = { files: [], pagePrints: 0, framePrints: 0, opened: [] };
    window.print = () => {
      if (isFrame) top.seen.framePrints += 1;
      else top.seen.pagePrints += 1;
    };
    // With no address yet it is the tab made at the tap; it counts once it is sent somewhere.
    window.open = (url) => {
      if (url) {
        top.seen.opened.push(String(url));
        return null;
      }
      const location = {
        set href(to: string) {
          top.seen.opened.push(to);
        },
      };
      return { closed: false, location, close: () => undefined } as unknown as Window;
    };
    const make = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (file: Blob) => {
      if (file.type === 'application/pdf') {
        void file.arrayBuffer().then((b) => {
          top.seen.files.push(btoa(String.fromCharCode(...new Uint8Array(b))));
        });
      }
      return make(file);
    };
  });
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Send code' }).click();
  const code = page.getByLabel('6-digit code from the email');
  await expect(async () => {
    const res = await page.request.get(
      `/api/auth/test-otp?channel=email&recipient=${encodeURIComponent(email)}`,
    );
    expect(res.status()).toBe(200);
    await code.fill(((await res.json()) as { otp: string }).otp);
  }).toPass({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).not.toHaveURL(/login/);
  return page;
}

test('desk vitals reach the doctor, and the approved PDF reaches the desk and the patient', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const run = String(Date.now()).slice(-8);
  const name = `Test Visit ${run}`;
  const desk = await signIn(browser, 'reception.a@example.test');
  const doctor = await signIn(browser, 'doctor.a@example.test');

  // 1. The desk gives a token. Half a BP is not saved.
  await desk.goto('/reception-queue');
  await desk.getByLabel('Phone or name').fill(`98${run}`);
  await desk.getByLabel('Name', { exact: true }).fill(name);
  await desk.getByLabel('Age, sex').fill('41F');
  await desk.getByRole('button', { name: 'Add vitals' }).click();
  await desk.getByLabel('BP', { exact: true }).fill('142');
  await desk.getByLabel('Pulse', { exact: true }).fill('86');
  await desk.getByLabel('Weight kg').fill('61.5');
  await desk.getByRole('button', { name: 'Give token' }).click();
  await expect(desk.getByText("BP “142” can't be read.", { exact: false })).toBeVisible();
  await shot(desk, '1-desk-half-bp');
  await desk.getByLabel('BP', { exact: true }).fill('142/88');
  await desk.getByRole('button', { name: 'Give token' }).click();
  await expect(desk.getByTestId('waiting-queue-list')).toContainText(name);
  await shot(desk, '2-desk-token');

  // The desk adds one more from the patient's row in the queue.
  await desk.getByRole('button', { name: `More: ${name}` }).click();
  const waiting = desk.getByTestId('waiting-queue-list');
  await waiting.getByRole('button', { name: 'Add vitals' }).click();
  await waiting.getByLabel('Temp °F').fill('99.4');
  await waiting.getByRole('button', { name: 'Save vitals' }).click();
  await expect(desk.getByText(`Vitals saved for ${name}.`)).toBeVisible();

  // 2. The doctor sees the desk's vitals and corrects one.
  await doctor.goto('/consult');
  await doctor
    .getByRole('button', { name: /^(Queue|Open the queue)/ })
    .first()
    .click();
  await doctor.getByLabel('Consultation queue').getByText(name).click();
  await expect(doctor.getByRole('heading', { name: new RegExp(name) })).toBeVisible();
  const vitals = doctor.getByTitle('Edit vitals');
  await expect(vitals).toHaveText('BP 142/88 · 99.4°F · 61.5kg · 86 bpm');
  await vitals.click();
  await expect(doctor.getByLabel('BP', { exact: true })).toHaveValue('142/88');
  await doctor.getByLabel('Pulse (bpm)').fill('80');
  await doctor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(vitals).toHaveText('BP 142/88 · 99.4°F · 61.5kg · 80 bpm');
  await shot(doctor, '3-doctor-vitals');

  // 3. Approving stores the PDF by itself. The doctor doesn't press Print.
  await doctor.getByLabel('Advice').fill('Rest for two days');
  const stored = doctor.waitForResponse(
    (r) => /\/api\/rx\/[^/]+\/pdf$/.test(r.url()) && r.request().method() === 'POST',
  );
  await doctor.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(doctor.getByText(/approved & saved/)).toBeVisible();
  const store = await stored;
  expect(store.status()).toBe(201);
  const approvedPdf = (store.request().postDataJSON() as { pdfBase64: string }).pdfBase64;
  await shot(doctor, '4-doctor-approved');
  expect(await seen(doctor)).toMatchObject({ pagePrints: 0, framePrints: 0, opened: [] });

  // 4. The desk prints exactly that PDF, and it leaves the list only when the paper came out.
  await desk.reload();
  await desk.getByRole('tab', { name: /to print/ }).click();
  const row = desk.getByRole('listitem').filter({ hasText: name });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Print', exact: true }).click();
  await expect(row.getByText('Did the paper come out?', { exact: false })).toBeVisible();
  await expect.poll(async () => (await seen(desk)).files).toEqual([approvedPdf]);
  expect(await seen(desk)).toMatchObject({ pagePrints: 0, framePrints: 1 });
  await shot(desk, '5-desk-print');

  // 5. The desk's WhatsApp message carries a link to the public site.
  await row.getByRole('button', { name: 'WhatsApp', exact: true }).click();
  await expect.poll(async () => (await seen(desk)).opened.length).toBe(1);
  const message = new URL((await seen(desk)).opened[0] ?? '').searchParams.get('text') ?? '';
  const link = /https?:\/\/\S+/.exec(message)?.[0] ?? '';
  expect(link.startsWith(`${PUBLIC_SITE}/p/rx/`)).toBe(true);
  expect(message).not.toContain(name);

  // 6. The patient opens it on a phone.
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const patient = await phone.newPage();
  await patient.goto(link);
  await expect(patient.getByRole('heading', { name: 'Open prescription' })).toBeVisible();
  await expect(patient.getByText(name)).toHaveCount(0);
  await shot(patient, '6-patient-pin');
  for (const digit of run.slice(-4)) {
    await patient.getByRole('button', { name: digit, exact: true }).click();
  }
  await patient.getByRole('button', { name: 'Open' }).click();
  await expect(patient.getByRole('heading', { name: new RegExp(name) })).toBeVisible();
  await expect(patient.getByText('Rest for two days')).toBeVisible();
  await shot(patient, '7-patient-prescription');

  // 7. "Yes, printed" takes it off the list.
  await row.getByRole('button', { name: 'Print', exact: true }).click();
  await row.getByRole('button', { name: 'Yes, printed' }).click();
  await expect(row).toHaveCount(0);
  await shot(desk, '8-desk-printed');
});
