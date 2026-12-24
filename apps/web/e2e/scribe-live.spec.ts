import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { idbCounts } from './scribe-harness';

/*
 * T-122: the scribe from the microphone to the printed prescription, on the real API in workerd and
 * both real databases. Only Google is a stand-in (apps/api/test/probe/scribe-live/worker.ts). The sound is
 * Chromium's own beep, or a made-up voice from SCRIBE_LIVE_WAV. Needs the dev databases:
 *
 *   docker compose -f docker-compose.dev.yml up -d --wait
 *   pnpm --filter @clinic-os/db run migrate && pnpm --filter @clinic-os/db run seed
 *   pnpm --filter @clinic-os/db run dev-roles && pnpm --filter @clinic-os/drug-import run import
 *   E2E_SCRIBE_LIVE=1 pnpm exec playwright test apps/web/e2e/scribe-live.spec.ts --project=web
 */
const WAV = process.env.SCRIBE_LIVE_WAV;
test.skip(process.env.E2E_SCRIBE_LIVE !== '1', 'needs the local databases (E2E_SCRIBE_LIVE=1)');
test.describe.configure({ mode: 'serial' });
test.use({
  permissions: ['microphone'],
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      ...(WAV ? [`--use-file-for-fake-audio-capture=${WAV}`] : []),
    ],
  },
});

/** `localhost` like the web app: the sign-in cookie belongs to the host, whatever the port. */
const API = 'http://localhost:8798';
const DB = (user: string, port: number, name: string) =>
  `postgres://${user}:dev_only_not_secret@127.0.0.1:${port}/${name}`;
const CONTROL = [5432, 'clinic_os_dev'] as const;
const PATIENT = [5434, 'clinic_os_patients'] as const;
/** The seeded clinic and its doctor (packages/db/src/seed.ts). */
const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const DOCTOR = 'doctor.a@example.test';
/** Adds the patient: a doctor's account can't (T-129). */
const RECEPTION = 'reception.a@example.test';
const EVIDENCE = 'f'.repeat(64);

let worker: ChildProcess | undefined;
let workerLog = '';

const sql = async <T>(on: 'control' | 'patient', query: string): Promise<T[]> => {
  const res = await fetch(`${API}/__test/sql`, {
    method: 'POST',
    body: JSON.stringify({ on, query }),
  });
  if (!res.ok) throw new Error(`test query failed: ${res.status}`);
  return (await res.json()) as T[];
};
const google = (mode: 'ok' | 'busy' | 'broken' | 'slow') =>
  fetch(`${API}/__test/mode`, { method: 'POST', body: mode });
/** Runs the every-minute clean-up job as if `minutes` had passed. */
const cleanUpAfter = (minutes: number) =>
  fetch(`${API}/__test/cron`, { method: 'POST', body: String(minutes * 60_000) });
const heard = async () =>
  (await (await fetch(`${API}/__test/heard`)).json()) as { audio: string; questions: number };

/**
 * With SCRIBE_LIVE_GOOGLE=1: forwards the questions to Google and notes how long each took. Node
 * does this because the local Worker can not use a proxy (NODE_USE_ENV_PROXY=1).
 */
const LIVE = process.env.SCRIBE_LIVE_GOOGLE === '1';
const timings: { status: number; ms: number }[] = [];
const relay = createServer((req, res) => {
  void (async () => {
    const body: Buffer[] = [];
    for await (const part of req) body.push(part as Buffer);
    const started = Date.now();
    const answer = await fetch(`https://generativelanguage.googleapis.com${req.url ?? ''}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': String(req.headers['x-goog-api-key'] ?? ''),
      },
      body: Buffer.concat(body),
    });
    const text = await answer.text();
    timings.push({ status: answer.status, ms: Date.now() - started });
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(text);
  })().catch(() => res.writeHead(502).end());
});

test.beforeAll(async () => {
  test.setTimeout(120_000);
  if (LIVE) await new Promise<void>((r) => relay.listen(8799, '127.0.0.1', r));
  const vars = {
    CONTROL_DATABASE_URL: DB('clinic_app', ...CONTROL),
    DEFAULT_PATIENT_DATABASE_URL: DB('clinic_app', ...PATIENT),
    AUTH_DATABASE_URL: DB('clinic_auth', ...CONTROL),
    STORAGE_SWEEPER_DATABASE_URL: DB('clinic_storage_sweeper', ...PATIENT),
    CONTROL_OWNER_URL: DB('clinic_dev', ...CONTROL),
    PATIENT_OWNER_URL: DB('clinic_dev', ...PATIENT),
    CLINIC_DB_ENCRYPTION_KEY: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=', // dev placeholder
    BETTER_AUTH_SECRET: 'test-only-secret-not-used-anywhere-else-0123456789',
    BETTER_AUTH_URL: 'http://localhost:5173',
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
    AI_MODE: 'dev_synthetic',
    VERTEX_MODEL_ID: process.env.VERTEX_MODEL_ID ?? 'gemini-3.5-flash-lite',
    GEMINI_DEV_SYNTHETIC_API_KEY: process.env.GEMINI_DEV_SYNTHETIC_API_KEY ?? 'stand-in',
    SCRIBE_LIVE_GOOGLE: LIVE ? '1' : '',
    SCRIBE_LIVE_RELAY: 'http://127.0.0.1:8799',
  };
  worker = spawn(
    'pnpm',
    [
      ...['exec', 'wrangler', 'dev', '-c', 'test/probe/scribe-live/wrangler.jsonc'],
      ...['--ip', '127.0.0.1', '--port', '8798', '--env-file', '/dev/null'],
      ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
    ],
    {
      cwd: fileURLToPath(new URL('../../api', import.meta.url)),
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    },
  );
  worker.stdout?.on('data', (b: Buffer) => (workerLog += b.toString()));
  worker.stderr?.on('data', (b: Buffer) => (workerLog += b.toString()));
  await expect
    .poll(() => heard().then(Boolean, () => false), { timeout: 90_000, message: workerLog })
    .toBe(true);

  // The clean-up job's own login, as infra/server/api.sh makes it on the real server.
  await sql(
    'patient',
    `ALTER ROLE clinic_storage_sweeper LOGIN PASSWORD 'dev_only_not_secret'`, // local dev database
  );
  // A passing score for this throwaway clinic only, so its scribe may be switched on. The real rule
  // (packages/scribe/src/gate.ts and its trigger) still decides; nothing here goes around it.
  await sql(
    'control',
    `WITH run AS (
       INSERT INTO scribe_eval_runs (clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn,
                                     predicted_rows, hallucinated_rows, pipeline_version, report_sha256)
       VALUES ('${CLINIC}', 'owner_clips', 'vertex', 'vertex_mumbai', 1, 1, 0, 0, 1, 0,
               'local-test', '${EVIDENCE}') RETURNING id)
     INSERT INTO clinic_scribe_settings (clinic_id, live, eval_run_id)
     SELECT '${CLINIC}', true, id FROM run
     ON CONFLICT (clinic_id) DO UPDATE SET live = true, eval_run_id = EXCLUDED.eval_run_id`,
  );
});
test.afterEach(async ({ page }) => {
  if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
});
test.afterAll(() => {
  relay.close();
  if (worker?.pid) process.kill(-worker.pid, 'SIGTERM');
});

/** A signed-in doctor with a new made-up patient in the cabin, on the consultation screen. */
async function openVisit(page: Page, consent = true): Promise<string> {
  // By path start: in dev, source files are served from folders that are also called `api`.
  const toApi = (url: URL) => url.pathname.startsWith('/api/');
  await page.route(toApi, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/realtime/stream') return route.abort();
    // Fetched and handed back, not redirected: the browser keeps the sign-in cookie this way.
    const res = await route.fetch({ url: `${API}${url.pathname}${url.search}`, timeout: 120_000 });
    await route.fulfill({ response: res });
  });
  await page.goto('/login');
  const visit = await page.evaluate(
    async ({ email, reception, clinic, phone, consent, notice }) => {
      const call = async (path: string, body?: unknown) => {
        const res = await fetch(path, {
          method: body ? 'POST' : 'GET',
          headers: { 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
        return (await res.json()) as Record<string, string>;
      };
      const signIn = async (address: string) => {
        await call('/api/auth/email-otp/send-verification-otp', {
          email: address,
          type: 'sign-in',
        });
        const { otp } = await call(`/api/auth/test-otp?recipient=${encodeURIComponent(address)}`);
        await call('/api/auth/sign-in/email-otp', { email: address, otp });
      };
      await signIn(reception);
      const seen = await call('/api/d/reception-queue/check-in', {
        new_patient: { phone, full_name: 'Test Voice Patient', age_years: 41, sex: 'female' },
        consent: { ambient_recording: consent, notice_version: notice },
      });
      await call('/api/auth/sign-out', {});
      await signIn(email);
      const me = await call('/api/me');
      if (!JSON.stringify(me).includes(clinic))
        throw new Error(`not signed in: ${JSON.stringify(me)}`);
      await call(`/api/d/reception-queue/encounters/${seen.encounter_id}/call-next`, {}).catch(
        () => undefined,
      );
      return seen.encounter_id ?? '';
    },
    {
      email: DOCTOR,
      reception: RECEPTION,
      clinic: CLINIC,
      phone: `9${String(Date.now()).slice(-9)}`,
      consent,
      notice: CONSENT_NOTICE_VERSION,
    },
  );
  await page.goto(`/consult/${visit}${WAV ? '' : '?scribe_vad=off'}`);
  await expect(page.getByRole('heading', { name: /Test Voice Patient/ })).toBeVisible();
  return visit;
}

async function startRecording(page: Page) {
  await page.getByRole('button', { name: 'Start Recording' }).click();
  await expect(page.getByText('Listening')).toBeVisible();
}

async function record(page: Page, seconds: number) {
  await startRecording(page);
  await page.waitForTimeout(seconds * 1000);
  await page.getByRole('button', { name: 'Stop and write' }).click();
}

/** Files of this visit's recording still on the server. */
async function filesLeft(visit: string): Promise<number> {
  const [row] = await sql<{ n: number }>(
    'patient',
    `SELECT count(t.key)::int AS n FROM dk_ambient_scribe_sessions s
       JOIN storage_transient t ON t.key LIKE 'scribe-audio/%' || s.id || '%'
      WHERE s.encounter_id = '${visit}'`,
  );
  return row?.n ?? 0;
}

/** How long the sound that Google got is, decoded by the browser. */
async function secondsHeard(page: Page): Promise<number> {
  const { audio } = await heard();
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return (await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(bytes.buffer)).duration;
  }, audio);
}

/** No prescription of this visit was approved by itself, and no medicine was filled in. */
async function expectNothingWritten(page: Page, visit: string) {
  await expect(page.locator('[data-med-row]')).toHaveCount(0);
  const [row] = await sql<{ n: number }>(
    'patient',
    `SELECT count(*)::int AS n FROM prescriptions WHERE encounter_id = '${visit}'
        AND (status <> 'draft' OR jsonb_array_length(structured_rx -> 'medications') > 0)`,
  );
  expect(row?.n).toBe(0);
}

/** Every trace of the recording is gone, on the server and in the browser. */
async function expectWiped(page: Page, visit: string, reason: string) {
  await expect
    .poll(async () => {
      const [row] = await sql<{ left: string; reason: string }>(
        'patient',
        `SELECT (SELECT count(*) FROM storage_transient WHERE key LIKE 'scribe-audio/%' || s.id || '%')::text AS left,
                s.wipe_reason AS reason
           FROM dk_ambient_scribe_sessions s WHERE s.encounter_id = '${visit}'`,
      );
      return row;
    })
    .toEqual({ left: '0', reason });
  expect(await idbCounts(page)).toEqual({ sessions: 0, chunks: 0 });
}

const approve = (page: Page) => page.getByRole('button', { name: 'Approve, Print & Send' });

test('record, draft, a dose nobody said, approve, print', async ({ page }) => {
  test.setTimeout(180_000);
  await google('ok');
  const visit = await openVisit(page);
  const seconds = Number(process.env.SCRIBE_LIVE_SECONDS ?? 24);
  await record(page, seconds);
  await expect(page.getByText(/Draft ready/)).toBeVisible({ timeout: 90_000 });
  await expectWiped(page, visit, 'extracted');

  if (LIVE) {
    // SCRIBE_LIVE_WAV must be a visit where the doctor gives Dolo 650 without saying how much.
    console.warn('Google answered:', timings.map((t) => `${t.status} in ${t.ms} ms`).join(', '));
  } else {
    // Google got the whole visit: decoded here by the browser, not only the first pieces.
    expect(await secondsHeard(page)).toBeGreaterThan(seconds - 0.2);
  }

  // The stand-in made up "1 tablet". It is not on the screen, and Approve waits for the doctor.
  await expect(page.locator('[data-med-row="0"]')).toContainText('Dolo 650');
  await expect(approve(page)).toBeDisabled();
  await expect(page.getByText('1 missing dose')).toBeVisible();
  await page.locator('[data-missing-field="dose"]').selectOption('1 tablet');
  // One step from sound: nothing but Google's own words backs the row, so the doctor confirms it.
  await expect(approve(page)).toBeDisabled();
  await expect(page.getByText(/^Heard: “Dolo 650/)).toBeVisible();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(approve(page)).toBeEnabled();
  await approve(page).click();
  await expect(page.getByText(/approved & saved/)).toBeVisible();

  const [rx] = await sql<{ status: string; ai: unknown; dose: string }>(
    'patient',
    `SELECT status, ai_draft_rx #> '{rx,medications,0,dose}' AS ai,
            structured_rx #>> '{medications,0,dose}' AS dose
       FROM prescriptions WHERE encounter_id = '${visit}' ORDER BY version DESC LIMIT 1`,
  );
  expect(rx).toEqual({ status: 'approved', ai: null, dose: '1 tablet' });

  const printed = page.waitForEvent('popup', { timeout: 30_000 }).catch(() => null);
  const saved = page.waitForEvent('download', { timeout: 30_000 }).catch(() => null);
  await page.getByRole('button', { name: 'Print PDF' }).click();
  expect(await Promise.race([printed, saved])).not.toBeNull();
  expect(workerLog).not.toContain('Test Voice Patient');
  expect(workerLog).not.toContain('bukhar');
});

test('the connection drops while the prescription is being written', async ({ page }) => {
  test.setTimeout(120_000);
  await google('slow');
  const visit = await openVisit(page);
  let cut = false;
  await page.route('**/finish', async (route) => {
    if (cut) return route.fallback();
    cut = true;
    // The server gets the request and works on; the browser never hears back.
    void route.fetch({ url: `${API}${new URL(route.request().url()).pathname}` }).catch(() => null);
    await new Promise((r) => setTimeout(r, 1_500));
    await route.abort('connectionreset');
  });
  await record(page, 3);
  await expect(page.getByText(/Draft ready/)).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-med-row="0"]')).toContainText('Dolo 650');
  expect((await heard()).questions).toBe(1); // written once, not twice
  await expectWiped(page, visit, 'extracted');
});

for (const mode of ['busy', 'broken'] as const) {
  test(`Google is ${mode}: the doctor is told, can type, and nothing is filled in`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await google(mode);
    const visit = await openVisit(page);
    await record(page, 3);
    await expect(page.getByText(/could not read this recording/)).toBeVisible({ timeout: 60_000 });
    await expectWiped(page, visit, 'extraction_failed');
    await expectNothingWritten(page, visit);
    await expect(page.getByRole('button', { name: 'Templates' })).toBeVisible();
  });
}

test('a patient who did not agree can not be recorded', async ({ page }) => {
  await openVisit(page, false);
  await expect(page.getByText('the patient has not agreed to it')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start Recording' })).toHaveCount(0);
});

test('the network goes away while recording: nothing is lost', async ({ page }) => {
  test.setTimeout(120_000);
  await google('ok');
  const visit = await openVisit(page);
  let online = true;
  await page.route(/\/api\//, (route) =>
    online ? route.fallback() : route.abort('internetdisconnected'),
  );
  await startRecording(page);
  await page.waitForTimeout(4_000);
  online = false;
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.waitForTimeout(9_000);
  expect((await idbCounts(page)).chunks).toBeGreaterThan(0); // kept, locked, in the browser
  expect(await filesLeft(visit)).toBe(0);
  online = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForTimeout(3_000);
  await page.getByRole('button', { name: 'Stop and write' }).click();
  await expect(page.getByText(/Draft ready/)).toBeVisible({ timeout: 60_000 });
  expect(await secondsHeard(page)).toBeGreaterThan(15.8);
  await expectWiped(page, visit, 'extracted');
});

test('the tab is closed while recording: the sound is gone within 5 minutes', async ({ page }) => {
  test.setTimeout(120_000);
  await google('ok');
  const visit = await openVisit(page);
  await startRecording(page);
  await expect.poll(() => filesLeft(visit), { timeout: 30_000 }).toBeGreaterThan(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.close();
  await cleanUpAfter(0);
  expect(await filesLeft(visit)).toBeGreaterThan(0); // the doctor may still come back
  await cleanUpAfter(4); // the job runs every minute, so 5 minutes at most
  expect(await filesLeft(visit)).toBe(0);
  expect((await heard()).questions).toBe(0);
  const [rx] = await sql<{ n: number }>(
    'patient',
    `SELECT count(*)::int AS n FROM prescriptions WHERE encounter_id = '${visit}'`,
  );
  expect(rx?.n).toBe(0);
});

test('a test site: recording opens with a warning, and closes when real data starts', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const dataMode = (mode: 'real' | 'synthetic') =>
    sql('control', `UPDATE system_settings SET data_mode = '${mode}' WHERE id = 1`);
  await sql('control', `UPDATE system_settings SET test_system = true WHERE id = 1`);
  await sql(
    'control',
    `WITH run AS (
       INSERT INTO scribe_eval_runs (clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn,
                                     predicted_rows, hallucinated_rows, pipeline_version, report_sha256)
       VALUES ('${CLINIC}', 'owner_clips', 'gemini_dev', 'dev_synthetic', 1, 1, 0, 0, 1, 0,
               'local-test', '${EVIDENCE}') RETURNING id)
     SELECT id FROM run`,
  );
  await sql(
    'control',
    `UPDATE clinic_scribe_settings SET live = true, eval_run_id =
       (SELECT id FROM app.latest_scribe_eval_run('${CLINIC}')) WHERE clinic_id = '${CLINIC}'`,
  );
  const warning = page.getByText('Test data only. Do not record a real patient.');
  try {
    await openVisit(page);
    await expect(warning).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Recording' })).toBeVisible();

    // An iPhone before iOS 18.4 can't make WebM: it says so and there is nothing to press.
    await page.addInitScript(() => (MediaRecorder.isTypeSupported = () => false));
    await page.reload();
    await expect(page.getByText(/This browser cannot record audio. Type/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Recording' })).toHaveCount(0);

    await dataMode('real');
    await page.reload();
    await expect(page.getByRole('heading', { name: /Test Voice Patient/ })).toBeVisible();
    await expect(warning).toHaveCount(0);
    await expect(page.getByText(/This browser cannot record audio/)).toHaveCount(0);
  } finally {
    await dataMode('synthetic'); // the mark stays cleared
  }
});
