import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { expect, test, type Page } from './signed-in';

const isPageChunk = (url: string) => url.includes('ReceptionQueuePage');

/** An answer on file, as the front desk search returns it. */
const agreed = {
  granted: true,
  notice_version: CONSENT_NOTICE_VERSION,
  language: 'en',
  recorded_at: '2026-12-10T05:00:00+00:00',
};

// The browser that has a PDF viewer: the default test browser downloads PDFs instead.
test.use({ channel: 'chromium' });

test.describe('Reception Front Desk (a3 / reception-queue)', () => {
  test('route is locked and chunk not downloaded when dock is off', async ({ page }) => {
    const requested: string[] = [];
    page.on('request', (r) => requested.push(r.url()));
    await page.goto('/reception-queue');
    await expect(
      page.getByRole('heading', { name: 'Reception Queue is not active' }),
    ).toBeVisible();
    expect(requested.filter(isPageChunk)).toEqual([]);
  });

  test('check-in -> live queue -> call next -> print tray works end-to-end with zero external fonts', async ({
    page,
  }) => {
    const externalFonts: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com')) {
        externalFonts.push(url);
      }
    });

    const doctorId = '00000000-0000-4000-8000-00000000d001';
    const patientA = {
      id: '00000000-0000-4000-8000-00000000p001',
      phone: '+919820144120',
      full_name: 'Test Ramesh Kulkarni',
      age_years: 62,
      sex: 'male',
      allergies: [],
      consents: { ambient_recording: agreed, whatsapp_rx: null },
    };
    const patientB = {
      id: '00000000-0000-4000-8000-00000000p002',
      phone: '+919820144120',
      full_name: 'Test Sunita Kulkarni',
      age_years: 58,
      sex: 'female',
      allergies: [],
      consents: { ambient_recording: agreed, whatsapp_rx: null },
    };

    const inCabin: Record<string, unknown>[] = [];
    const waiting: Record<string, unknown>[] = [];
    let printTray = [
      {
        prescription_id: '00000000-0000-4000-8000-00000000r001',
        encounter_id: '00000000-0000-4000-8000-00000000e099',
        patient_id: '00000000-0000-4000-8000-00000000p099',
        patient_name: 'Test Meena Devi',
        patient_age_years: 63,
        patient_sex: 'female',
        patient_phone: '+919000000099',
        approved_at: new Date().toISOString(),
        medication_count: 3,
        tray_status: 'ready',
        printed_at: null,
        whatsapp_sent_at: null,
        whatsapp_consent_granted: true,
        structured_rx: { medications: [] },
      },
    ];
    let nextToken = 14;

    await page.route('**/api/d/reception-queue/**', async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace('/api/d/reception-queue', '');
      const method = route.request().method();

      if (path === '/stream') {
        await route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: 'event: connected\ndata: {"type":"connected","version":0}\n\n',
        });
        return;
      }

      if (path === '/state' && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            settings: {
              default_fee_inr: 500,
              token_prefix: 'A',
              require_ambient_consent: true,
            },
            doctors: [{ id: doctorId, name: 'Dr. Sharma' }],
            in_cabin: inCabin,
            waiting,
            print_tray: printTray,
            stats: {
              total_waiting: waiting.length,
              in_cabin_count: inCabin.length,
              avg_wait_minutes: 4,
            },
          }),
        });
        return;
      }

      if (path === '/patients/search' && method === 'POST') {
        const { q } = route.request().postDataJSON() as { q: string };
        const matches = q.includes('98201') ? [patientA, patientB] : [];
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ patients: matches }),
        });
        return;
      }

      if (path === '/check-in' && method === 'POST') {
        const payload = route.request().postDataJSON() as {
          patient_id?: string;
          fee_status: string;
          consent: { ambient_recording: boolean | null };
        };
        const p = payload.patient_id === patientB.id ? patientB : patientA;
        const encId = `00000000-0000-4000-8000-00000000e0${nextToken}`;
        const token = nextToken;
        nextToken += 1;
        waiting.push({
          encounter_id: encId,
          patient_id: p.id,
          doctor_id: doctorId,
          token_number: token,
          status: 'waiting',
          queue_position: waiting.length,
          vitals: {},
          created_at: new Date().toISOString(),
          patient_name: p.full_name,
          patient_age_years: p.age_years,
          patient_sex: p.sex,
          patient_phone: p.phone,
          allergies: [],
          fee_status: payload.fee_status,
          fee_amount_paise: 50000,
          consent_ambient: payload.consent.ambient_recording,
          consent_whatsapp: true,
          consent_language: 'en',
        });
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            encounter_id: encId,
            patient_id: p.id,
            token_number: token,
          }),
        });
        return;
      }

      if (path.endsWith('/call-next') && method === 'POST') {
        const encId = path.split('/')[2];
        const idx = waiting.findIndex((wRow) => wRow.encounter_id === encId);
        if (idx >= 0) {
          const [picked] = waiting.splice(idx, 1);
          inCabin.splice(0, inCabin.length, {
            ...picked,
            status: 'in_consult',
            queue_position: null,
          });
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true }),
        });
        return;
      }

      if (path.endsWith('/printed') && method === 'POST') {
        const rxId = path.split('/')[2];
        printTray = printTray.filter((item) => item.prescription_id !== rxId);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true }),
        });
        return;
      }

      await route.fallback();
    });

    const chunkReq = page.waitForRequest((r) => isPageChunk(r.url()));
    await page.goto('/reception-queue?docks=reception-queue');
    await chunkReq;

    await expect(page.locator('[data-dock-page="reception-queue"]')).toBeVisible();
    await expect(page.getByText('No patients waiting')).toBeVisible();

    // Keyboard shortcut N focuses search input; phone lookup reveals family chips.
    await page.keyboard.press('n');
    await page.getByLabel('Phone or name').fill('9820144120');
    await expect(page.getByRole('radio', { name: 'Test, 62M' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Test, 58F' })).toBeVisible();

    // Pick returning family member + toggle Cash + Issue Token.
    await page.getByRole('radio', { name: 'Test, 58F' }).click();
    // The answer on file is shown, and nothing is chosen for the patient.
    await expect(page.getByText('Agreed on 10 Dec 2026')).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Agrees', checked: true })).toHaveCount(0);
    await page.getByRole('radio', { name: 'Cash' }).click();
    await page.getByLabel('Cash received, ₹').fill('1000');
    await expect(page.getByText('Give back ₹500', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Give token' }).click();
    await expect(page.getByText('Token A-14 given.')).toBeVisible();

    await expect(page.getByTestId('waiting-queue-list')).toContainText('Test Sunita Kulkarni, 58F');
    await expect(page.getByTestId('waiting-queue-list')).toContainText('A-14');

    // Call Next moves patient into In Cabin highlight card.
    await page.getByRole('button', { name: 'Call next' }).click();
    await expect(page.getByTestId('in-cabin-card')).toContainText('Test Sunita Kulkarni, 58F');
    await expect(page.getByTestId('in-cabin-card')).toContainText('With Dr. Sharma now');

    // Ready to Print tray Print action clears printed item.
    await page.getByRole('tab', { name: '1 to print' }).click();
    await expect(page.getByText('Test Meena Devi, 63F')).toBeVisible();
    // With no saved PDF nothing is printed, it says so, and the prescription stays (T-134).
    let hasPdf = false;
    await page.route('**/api/rx/*/pdf', (route) =>
      hasPdf
        ? route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF\n' })
        : route.fulfill({ status: 404, json: { ok: false, code: 'PDF_NOT_FOUND' } }),
    );
    await page.evaluate(() => {
      const w = window as unknown as { pagePrints: number };
      w.pagePrints = 0;
      window.print = () => {
        w.pagePrints += 1;
      };
    });
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await expect(
      page.getByText('Nothing was printed: this prescription has no saved PDF yet'),
    ).toBeVisible();
    await expect(page.getByText('Test Meena Devi, 63F')).toBeVisible();

    hasPdf = true;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('Did the paper come out?')).toBeVisible();
    await expect(page.getByText('Test Meena Devi, 63F')).toBeVisible();
    expect(
      await page.evaluate(() => (window as unknown as { pagePrints: number }).pagePrints),
    ).toBe(0);
    await page.getByRole('button', { name: 'Yes, printed' }).click();
    await expect(page.getByText('Test Meena Devi, 63F')).toHaveCount(0);

    expect(externalFonts).toEqual([]);
  });
});

const waitingRow = (n: number, feeStatus: string) => ({
  encounter_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  patient_id: `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`,
  doctor_id: null,
  token_number: n,
  status: 'waiting',
  queue_position: n,
  vitals: {},
  created_at: new Date().toISOString(),
  patient_name: `Test Patient ${n}`,
  patient_age_years: 30,
  patient_sex: 'female',
  patient_phone: '+919000000000',
  allergies: [],
  fee_status: feeStatus,
  fee_amount_paise: 50000,
  consent_ambient: true,
  consent_whatsapp: false,
  consent_language: 'en',
});
const stateWith = (waiting: unknown[]) => ({
  ok: true,
  settings: {
    default_fee_inr: 500,
    token_prefix: 'A',
    require_ambient_consent: true,
  },
  doctors: [],
  in_cabin: [],
  waiting,
  print_tray: [],
  stats: { total_waiting: waiting.length, in_cabin_count: 0, avg_wait_minutes: 0 },
});

test.describe('Front desk refusals', () => {
  test('a refused payment is said in words and the visit stays due', async ({ page }) => {
    const waiting: unknown[] = [];
    const requestIds: string[] = [];
    await page.route('**/api/d/reception-queue/**', async (route) => {
      const path = new URL(route.request().url()).pathname.replace('/api/d/reception-queue', '');
      if (path === '/state') return route.fulfill({ json: stateWith(waiting) });
      if (path === '/patients/search') return route.fulfill({ json: { patients: [] } });
      if (path === '/check-in') {
        requestIds.push((route.request().postDataJSON() as { request_id: string }).request_id);
        if (requestIds.length === 1) return route.fulfill({ status: 500, json: {} });
        waiting.push(waitingRow(16, 'due'));
        return route.fulfill({
          status: 201,
          json: {
            ok: true,
            encounter_id: 'e',
            patient_id: 'p',
            token_number: 16,
            fee_status: 'due',
            payment_saved: false,
            payment_error: 'day_closed',
          },
        });
      }
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
    });
    await page.goto('/reception-queue?docks=reception-queue');
    await page.getByLabel('Phone or name').fill('9000000001');
    await page.getByLabel('Name', { exact: true }).fill('Test Walkin');
    await page.getByRole('button', { name: 'Give token' }).click();
    // Words, with no number: what was typed is still in the form (T-143).
    await expect(
      page.getByRole('alert').filter({ hasText: 'Not saved. Your entry is still here.' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Give token' }).click();

    await expect(page.getByText('the day is closed. The fee is still due.')).toBeVisible();
    await expect(page.getByTestId('waiting-queue-list')).toContainText('₹500 due');
    // Sent again from the same form: the same request id.
    expect(requestIds).toHaveLength(2);
    expect(requestIds[0]).toBe(requestIds[1]);
  });
});

test.describe('Front desk check-in form', () => {
  const penicillin = { substance: 'Penicillin', reaction: 'Rash', severity: 'severe' };
  const patient = {
    id: '00000000-0000-4000-9000-000000000031',
    phone: '+919000000031',
    full_name: 'Test Sunita Rao',
    age_years: 58,
    sex: 'female',
    allergies: [penicillin],
    consents: { ambient_recording: agreed, whatsapp_rx: { ...agreed, granted: false } },
  };

  /** Opens the front desk with one known patient. Returns the check-ins it sends. */
  async function open(page: Page, takesSplit = true, found: object = patient) {
    const sent: Record<string, unknown>[] = [];
    await page.route('**/api/d/reception-queue/**', async (route) => {
      const path = new URL(route.request().url()).pathname.replace('/api/d/reception-queue', '');
      if (path === '/state') {
        return route.fulfill({ json: { ...stateWith([]), takes_split: takesSplit } });
      }
      if (path === '/patients/search') return route.fulfill({ json: { patients: [found] } });
      if (path === '/check-in') {
        sent.push(route.request().postDataJSON() as Record<string, unknown>);
        return route.fulfill({
          status: 201,
          json: {
            ok: true,
            encounter_id: 'e',
            patient_id: patient.id,
            token_number: sent.length,
            fee_status: null,
            payment_saved: true,
            payment_error: null,
          },
        });
      }
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
    });
    await page.goto('/reception-queue?docks=reception-queue');
    return sent;
  }
  const pick = async (page: Page) => {
    await page.getByLabel('Phone or name').fill('9000000031');
    await page.getByRole('radio', { name: 'Test, 58F' }).click();
  };

  test('a split says what stays due and sends both amounts, and untouched allergies stay out', async ({
    page,
  }, testInfo) => {
    const sent = await open(page);
    await pick(page);
    await page.getByRole('radio', { name: 'Split' }).click();
    await expect(page.getByText('Enter what was paid')).toBeVisible();
    await page.getByRole('button', { name: 'Give token' }).click();
    expect(sent).toHaveLength(0);
    await page.getByLabel('Cash, ₹').fill('300');
    await expect(page.getByText('₹200 stays due')).toBeVisible();
    for (const [name, width, height] of [
      ['split-desk', 1366, 768],
      ['split-tablet', 834, 1112],
      ['split-phone', 390, 844],
      ['split-zoom200', 683, 384],
    ] as const) {
      await page.setViewportSize({ width, height });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(0);
      await testInfo.attach(name, {
        body: await page.screenshot({
          fullPage: true,
          ...(process.env.SHOTS ? { path: `${process.env.SHOTS}/${name}.png` } : {}),
        }),
        contentType: 'image/png',
      });
    }
    await page.getByLabel('UPI, ₹').fill('200');
    await expect(page.getByText('stays due')).toHaveCount(0);
    await page.getByRole('button', { name: 'Give token' }).click();
    await expect(page.getByText('Token A-01 given.')).toBeVisible();
    expect(sent[0]).toMatchObject({
      patient_id: patient.id,
      fee_status: 'split',
      fee_amount_paise: 50_000,
      fee_split: { cash_paise: 30_000, upi_paise: 20_000 },
    });
    expect(sent[0]).not.toHaveProperty('allergies');
  });

  test('a part of the fee is sent as it is, and the rest stays due (T-142)', async ({ page }) => {
    const sent = await open(page);
    await pick(page);
    await page.getByRole('radio', { name: 'Split' }).click();
    await page.getByLabel('UPI, ₹').fill('150');
    await expect(page.getByText('₹350 stays due')).toBeVisible();
    await page.getByRole('button', { name: 'Give token' }).click();
    await expect(page.getByText('Token A-01 given.')).toBeVisible();
    expect(sent[0]).toMatchObject({
      fee_status: 'split',
      fee_amount_paise: 50_000,
      fee_split: { cash_paise: 0, upi_paise: 15_000 },
    });
  });

  test('a changed allergy list is sent whole, by name', async ({ page }) => {
    const sent = await open(page);
    await pick(page);
    await page.getByLabel('Allergies').fill('Penicillin, Dust');
    await page.getByRole('button', { name: 'Give token' }).click();
    await expect(page.getByText('Token A-01 given.')).toBeVisible();
    expect(sent[0]?.allergies).toEqual([
      { substance: 'Penicillin', reaction: null, severity: null },
      { substance: 'Dust', reaction: null, severity: null },
    ]);
    expect(sent[0]?.allergies_shown).toEqual(['Penicillin']);
  });

  test('typing another phone clears everything that came from the picked patient', async ({
    page,
  }) => {
    await open(page);
    await pick(page);
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Test Sunita Rao');
    await expect(page.getByLabel('Allergies')).toHaveValue('Penicillin');
    const recording = page.getByRole('group', { name: 'Record the visit?' });
    await recording.getByRole('radio', { name: 'Says no' }).click();
    await page.getByLabel('Phone or name').fill('9000000032');
    for (const label of ['Name', 'Age, sex', 'Allergies']) {
      await expect(page.getByLabel(label, { exact: true })).toHaveValue('');
    }
    await expect(recording.getByRole('radio', { checked: true })).toHaveCount(0);
    await expect(page.getByText('Agreed on 10 Dec 2026')).toHaveCount(0);
  });

  test('an answer on file stands until the patient changes it', async ({ page }) => {
    const sent = await open(page);
    await pick(page);
    await expect(page.getByText('Agreed on 10 Dec 2026')).toBeVisible();
    await expect(page.getByText('Said no on 10 Dec 2026')).toBeVisible();
    await page.getByRole('button', { name: 'Give token' }).click();
    await expect(page.getByText('Token A-01 given.')).toBeVisible();
    expect(sent[0]?.consent).toMatchObject({ ambient_recording: null, whatsapp_rx: null });

    // By keyboard, in Hindi, on a phone. A slip can be undone.
    await page.setViewportSize({ width: 390, height: 844 });
    await pick(page);
    await page.getByRole('radio', { name: 'हिन्दी' }).click();
    await expect(page.getByText('को सहमति दी')).toBeVisible();
    const recording = page.getByRole('group', { name: 'रिकॉर्डिंग?' });
    await recording.getByRole('radio', { name: 'सहमत हैं' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(recording.getByRole('radio', { name: 'मना करते हैं' })).toBeChecked();
    const whatsapp = page.getByRole('group', { name: 'WhatsApp?' });
    await whatsapp.getByRole('radio', { name: 'सहमत हैं' }).click();
    await page.getByRole('button', { name: 'चुनाव हटाएँ' }).last().click();
    await expect(whatsapp.getByRole('radio', { checked: true })).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    if (process.env.SHOTS)
      await page.screenshot({ fullPage: true, path: `${process.env.SHOTS}/checkin-phone-hi.png` });
    await page.getByRole('button', { name: 'Give token' }).click();
    await expect(page.getByText('Token A-02 given.')).toBeVisible();
    expect(sent[1]?.consent).toMatchObject({
      ambient_recording: false,
      whatsapp_rx: null,
      language: 'hi',
    });
  });

  test('an agreement to an older notice is asked again', async ({ page }) => {
    await open(page, true, {
      ...patient,
      consents: { ambient_recording: { ...agreed, notice_version: '2025-01-v1' } },
    });
    await pick(page);
    await expect(
      page.getByText('Agreed to an older notice on 10 Dec 2026. Ask again.'),
    ).toBeVisible();
    await expect(page.getByText(/the consultation is not recorded/)).toBeVisible();
    if (process.env.SHOTS)
      await page.screenshot({ fullPage: true, path: `${process.env.SHOTS}/checkin-desk.png` });
  });

  test('Split is not offered where it cannot be saved', async ({ page }) => {
    await open(page, false);
    await expect(page.getByRole('radio', { name: 'Pay later' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Split' })).toHaveCount(0);
  });
});

// Speed is measured on the built app. The development server runs React's development build,
// which is several times slower and is not what a clinic gets.
test.describe('Front desk speed, built app', () => {
  const webDir = fileURLToPath(new URL('..', import.meta.url));
  let outDir = '';
  let origin = '';
  let close: () => Promise<void> = async () => {};

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Each worker builds into its own folder, so Vite's one-build lock is not needed.
    outDir = await mkdtemp(join(tmpdir(), 'front-desk-built-'));
    await promisify(execFile)(
      'pnpm',
      ['exec', 'vite', 'build', '--outDir', outDir, '--bypass-lock'],
      {
        cwd: webDir,
        env: { ...process.env, NODE_ENV: 'production' },
      },
    );
    const { preview } = await import('vite');
    const server = await preview({
      root: webDir,
      build: { outDir },
      preview: { port: 5300, strictPort: false },
    });
    origin = server.resolvedUrls?.local[0]?.replace(/\/$/, '') ?? '';
    close = () => new Promise((done) => server.httpServer.close(() => done()));
  });

  test.afterAll(async () => {
    await close();
    if (outDir) await rm(outDir, { recursive: true, force: true });
  });

  test('with 300 waiting and a slow processor, Call next never freezes over 100 ms', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const waiting = Array.from({ length: 300 }, (_, i) => waitingRow(i + 1, 'cash'));
    // Not '**/api/**': only the server's own paths. The built app learns its docks from the server.
    await page.route('**/api/docks', (route) =>
      route.fulfill({ json: { enabled: ['reception-queue'] } }),
    );
    await page.route('**/api/realtime/stream', (route) =>
      route.fulfill({ contentType: 'text/event-stream', body: '' }),
    );
    await page.route('**/api/d/reception-queue/**', async (route) => {
      const path = new URL(route.request().url()).pathname.replace('/api/d/reception-queue', '');
      if (path === '/state') return route.fulfill({ json: stateWith(waiting) });
      if (path.endsWith('/call-next')) {
        waiting.shift();
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
    });
    await page.goto(`${origin}/reception-queue`);
    const callNext = page.getByRole('button', { name: 'Call next' });
    await expect(callNext).toBeVisible();
    await expect(page.getByRole('list', { name: 'Waiting patients' }).locator('li')).toHaveCount(
      20,
    );
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.evaluate(() => {
      const w = window as unknown as { longest: number };
      w.longest = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) w.longest = Math.max(w.longest, e.duration);
      }).observe({ type: 'longtask' });
    });
    await callNext.click();
    await expect(page.getByRole('list', { name: 'Waiting patients' })).not.toContainText('A-01');
    await page.waitForTimeout(500);
    const longest = await page.evaluate(() => (window as unknown as { longest: number }).longest);
    test.info().annotations.push({ type: 'longest task, ms', description: String(longest) });
    expect(longest).toBeLessThan(101); // six frames of 16.68 ms read 100.1
  });
});

test('a QR check-in is confirmed, and its fee is taken at once or later', async ({ page }) => {
  const visit = (n: number, more: object) => ({
    encounter_id: `00000000-0000-4000-8000-0000000000e${n}`,
    patient_id: 'p1',
    doctor_id: null,
    token_number: n,
    queue_position: n,
    vitals: {},
    created_at: new Date().toISOString(),
    patient_name: `Test Visitor ${n}`,
    patient_age_years: 40,
    patient_sex: 'female',
    patient_phone: '+919000000001',
    allergies: [],
    fee_status: 'due',
    fee_amount_paise: null,
    consent_ambient: false,
    consent_whatsapp: false,
    consent_language: null,
    status: 'waiting',
    ...more,
  });
  const inCabin = visit(1, { status: 'in_consult', fee_amount_paise: 30_000 });
  const fromQr = visit(2, {});
  const waiting: object[] = [];
  const sent: [string, unknown][] = [];
  let refuse = true;
  await page.route('**/api/d/reception-queue/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/d/reception-queue', '');
    if (path === '/state') {
      return route.fulfill({
        json: {
          ok: true,
          settings: { default_fee_inr: 500, token_prefix: 'A', require_ambient_consent: true },
          doctors: [],
          in_cabin: [inCabin],
          waiting,
          print_tray: [],
          takes_split: true,
          stats: { total_waiting: 0, in_cabin_count: 1, avg_wait_minutes: 0 },
        },
      });
    }
    if (path.endsWith('/fee')) {
      const id = path.split('/')[2] ?? '';
      sent.push([id, route.request().postDataJSON()]);
      if (id === inCabin.encounter_id) {
        if (refuse) {
          refuse = false;
          return route.fulfill({ status: 409, json: { error: 'fee_changed' } });
        }
        inCabin.fee_status = 'upi';
      } else {
        Object.assign(fromQr, { fee_status: 'cash', fee_amount_paise: 40_000 });
      }
      return route.fulfill({ json: { ok: true, payment_saved: true } });
    }
    return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
  });
  await page.route('**/api/d/qr-checkin/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/submissions')) {
      const item = {
        id: 's1',
        status: 'unverified',
        fullName: 'Test Visitor 2',
        ageYears: 40,
        sex: 'female',
        maskedPhone: '••••••0001',
        symptomChip: null,
        language: 'en',
        checkinNumber: 'Q-7',
      };
      return route.fulfill({ json: { submissions: waiting.length ? [] : [item] } });
    }
    if (path.endsWith('/confirm')) {
      waiting.push(fromQr);
      const reply = { ok: true, queueToken: 'A-02', encounterId: fromQr.encounter_id };
      return route.fulfill({ status: 201, json: reply });
    }
    return route.fulfill({ json: { candidates: [] } });
  });

  await page.goto('/reception-queue?docks=reception-queue,qr-checkin');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByRole('radio', { name: /New patient/ }).check();
  await page.getByRole('button', { name: 'Add to queue' }).click();

  // The payment is asked for next, with nothing else to press.
  const dialog = page.getByRole('dialog', { name: 'Payment for token A-02' });
  await dialog.getByLabel('Fee, ₹').fill('400');
  await dialog.getByLabel('Cash received, ₹').fill('300');
  await expect(dialog.getByRole('button', { name: 'Save payment' })).toBeDisabled();
  await dialog.getByLabel('Cash received, ₹').fill('500');
  await expect(dialog.getByText('Give back ₹100')).toBeVisible();
  await dialog.getByRole('button', { name: 'Save payment' }).click();
  await expect(page.getByText('Payment for token A-02 saved.')).toBeVisible();
  await expect(page.getByText('Cash ₹400')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Take payment: Test Visitor 2' })).toHaveCount(0);

  // Someone already with the doctor, for a fee on record: only what is due can be paid.
  await page.getByRole('button', { name: 'Take payment: Test Visitor 1' }).click();
  const later = page.getByRole('dialog', { name: 'Payment for token A-01' });
  await expect(later.getByText('₹300 due')).toBeVisible();
  await expect(later.getByRole('radio', { name: 'Pay later' })).toHaveCount(0);
  await later.getByRole('radio', { name: 'UPI' }).click();
  await later.getByRole('button', { name: 'Save payment' }).click();
  await expect(later.getByRole('alert')).toContainText('The amount due has changed');
  await later.getByRole('button', { name: 'Save payment' }).click();
  await expect(page.getByText('Payment for token A-01 saved.')).toBeVisible();
  expect(sent).toEqual([
    [fromQr.encounter_id, { fee_status: 'cash', fee_amount_paise: 40_000, owed_paise: 40_000 }],
    [inCabin.encounter_id, { fee_status: 'upi', owed_paise: 30_000 }],
    [inCabin.encounter_id, { fee_status: 'upi', owed_paise: 30_000 }],
  ]);
});

test('reception bill printing unwraps receipt envelope and prints only the tax invoice', async ({
  page,
}) => {
  const doctorId = '00000000-0000-4000-8000-00000000d001';
  const invoiceId = '00000000-0000-4000-8000-00000000b101';
  const waiting: Record<string, unknown>[] = [];

  await page.route('**/api/d/reception-queue/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/d/reception-queue', '');
    if (path === '/stream') {
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
    }
    if (path === '/state') {
      return route.fulfill({
        json: {
          ok: true,
          settings: { default_fee_inr: 500, token_prefix: 'A', require_ambient_consent: true },
          doctors: [{ id: doctorId, name: 'Dr. Sharma' }],
          in_cabin: [],
          waiting,
          print_tray: [],
          takes_split: true,
          billing_gst: {
            enabled: false,
            defaultGstBps: 1800,
            gstMode: 'exclusive',
            clinicGstin: '27ABCDE1234F1Z5',
          },
          stats: { total_waiting: waiting.length, in_cabin_count: 0, avg_wait_minutes: 0 },
        },
      });
    }
    if (path === '/patients/search') return route.fulfill({ json: { patients: [] } });
    if (path === '/check-in') {
      waiting.push({
        encounter_id: '00000000-0000-4000-8000-00000000e101',
        patient_id: '00000000-0000-4000-8000-00000000p101',
        doctor_id: doctorId,
        token_number: 1,
        status: 'waiting',
        queue_position: 0,
        vitals: {},
        created_at: new Date().toISOString(),
        patient_name: 'Test Print Patient',
        patient_age_years: 34,
        patient_sex: 'female',
        patient_phone: '+919820100101',
        allergies: [],
        fee_status: 'cash',
        fee_amount_paise: 59000,
        invoice_id: invoiceId,
        invoice_number: 'INV-20261226-0001',
        gst_paise: 9000,
        total_paise: 59000,
        consent_ambient: false,
        consent_whatsapp: false,
        consent_language: 'en',
      });
      return route.fulfill({
        status: 201,
        json: {
          ok: true,
          encounter_id: '00000000-0000-4000-8000-00000000e101',
          patient_id: '00000000-0000-4000-8000-00000000p101',
          token_number: 1,
          fee_status: 'cash',
          fee_amount_paise: 59000,
          fee_due_paise: 0,
          payment_saved: true,
          payment_error: null,
          invoice_id: invoiceId,
          invoice_number: 'INV-20261226-0001',
          subtotal_paise: 50000,
          gst_paise: 9000,
          total_paise: 59000,
        },
      });
    }
    return route.fulfill({ json: { ok: true } });
  });

  await page.route(`**/api/d/billing/invoices/${invoiceId}/receipt`, (route) =>
    route.fulfill({
      json: {
        ok: true,
        receipt: {
          clinic_name: 'Test Clinic',
          clinic_gstin: '27ABCDE1234F1Z5',
          upi_vpa: null,
          upi_payee_name: 'Test Clinic',
          upi_uri: null,
          invoice: {
            id: invoiceId,
            invoice_number: 'INV-20261226-0001',
            invoice_date: '2026-12-26',
            status: 'paid',
            patient_name: 'Test Print Patient',
            patient_phone: '+919820100101',
            clinic_gstin: '27ABCDE1234F1Z5',
            subtotal_paise: 50000,
            cgst_paise: 4500,
            sgst_paise: 4500,
            total_paise: 59000,
            paid_paise: 59000,
            refunded_paise: 0,
            due_paise: 0,
            note: null,
          },
          line_items: [
            {
              id: 'li-1',
              description: 'Consultation',
              quantity: 1,
              unit_price_paise: 50000,
              gst_bps: 1800,
              taxable_paise: 50000,
              cgst_paise: 4500,
              sgst_paise: 4500,
              line_total_paise: 59000,
            },
          ],
          payments: [
            {
              id: 'p-1',
              method: 'cash',
              amount_paise: 59000,
              reference: null,
              received_on: '2026-12-26',
            },
          ],
          refunds: [],
        },
      },
    }),
  );

  await page.addInitScript(() => {
    (window as unknown as { __printCalls: number }).__printCalls = 0;
    window.print = () => {
      (window as unknown as { __printCalls: number }).__printCalls += 1;
    };
  });

  await page.goto('/reception-queue?docks=reception-queue,billing');
  await page.getByLabel('Phone or name').fill('9820100101');
  await page.getByLabel('Name', { exact: true }).fill('Test Print Patient');
  await page.getByRole('switch', { name: 'Include GST' }).click();
  await expect(page.getByTestId('reception-gst-breakdown')).toContainText('CGST ₹45');
  await expect(page.getByTestId('reception-gst-breakdown')).toContainText('SGST ₹45');
  await expect(page.getByTestId('reception-gst-breakdown')).toContainText('Total ₹590');
  await page.getByRole('button', { name: 'Give token' }).click();

  await expect(page.getByText('Token A-01 given.')).toBeVisible();
  await page.getByRole('button', { name: 'Print bill', exact: true }).first().click();

  const modal = page.getByTestId('reception-receipt-modal');
  await expect(modal).toBeVisible();
  await expect(modal).toContainText('TAX INVOICE');
  await expect(modal).toContainText('INV-20261226-0001');
  await expect(modal).toContainText('CGST');
  await expect(modal).toContainText('SGST');
  await expect(modal).toContainText('₹590');
  await expect(modal).toContainText('Rupees Five Hundred Ninety Only');

  await page.getByRole('button', { name: 'Print Receipt' }).click();
  expect(
    await page.evaluate(() => (window as unknown as { __printCalls: number }).__printCalls),
  ).toBe(1);

  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('form', { name: 'New token' })).toBeHidden();
  await expect(modal).toBeVisible();
  await page.emulateMedia({ media: 'screen' });

  await page.getByRole('button', { name: 'Close' }).click();
  await expect(modal).toHaveCount(0);

  // Also open directly from the billed waiting row.
  await page.getByRole('button', { name: 'Print bill: Test Print Patient' }).click();
  await expect(page.getByTestId('reception-receipt-modal')).toContainText('INV-20261226-0001');
});
