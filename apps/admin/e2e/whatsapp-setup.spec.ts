// Automatic WhatsApp, one click away (T-133). The server is mocked; made-up numbers only.
import { expect, test, type Page } from '@playwright/test';

const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const TEXTS = [
  {
    name: 'soma_prescription_ready',
    blanks: ['clinic'],
    button_url: 'https://soma.example.test/p/rx/{{1}}',
    text: {
      en: {
        body: 'Your prescription from {{1}} is ready.',
        footer: 'Reply STOP to end messages.',
        button: 'Open prescription',
      },
      hi: {
        body: 'आपका पर्चा तैयार है। क्लिनिक: {{1}}।',
        footer: 'संदेश बंद करने के लिए "बंद" लिखकर भेजें।',
        button: 'पर्चा खोलें',
      },
    },
  },
  {
    name: 'soma_report_ready',
    blanks: ['clinic'],
    button_url: null,
    text: {
      en: { body: 'A report is ready for you at {{1}}.', footer: 'Reply STOP to end messages.' },
      hi: { body: 'आपकी रिपोर्ट {{1}} में तैयार है।', footer: 'संदेश बंद करने के लिए "बंद" लिखकर भेजें।' },
    },
  },
];
const READY = {
  ok: true,
  real_data: true,
  connected: true,
  server_keys: false,
  real_messages: false,
  blockers: [] as string[],
  setup: {
    webhook_url: 'https://web.example.test/api/public/whatsapp/webhook',
    replies: true,
    test_number: true,
    business: true,
    storage: true,
    webhook: 'seen',
    texts: false,
    arrived: null,
  },
  test: null as unknown,
  texts: TEXTS,
};
const NEW = {
  ...READY,
  connected: false,
  blockers: ['no_keys', 'storage'],
  setup: {
    ...READY.setup,
    replies: false,
    test_number: false,
    business: false,
    storage: false,
    webhook: null,
  },
};

type Setup = Omit<typeof READY, 'setup'> & { setup: Record<string, unknown> };

async function stand(page: Page, start: Setup) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  let now = start;
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!path.startsWith('/api/')) return route.fallback();
    const method = route.request().method();
    const json = (body: unknown) => route.fulfill({ json: body });
    if (method !== 'GET' && !path.includes('/access'))
      sent.push({ method, path, body: route.request().postDataJSON() as unknown });
    if (path === '/api/admin/whoami') return json({ ok: true, userId: 'a', twoFactor: true });
    if (path === '/api/admin/access') return json({ ok: true, level: 'super_admin' });
    if (path === '/api/admin/whatsapp') return json(now);
    if (path === '/api/admin/whatsapp/test') {
      now = {
        ...now,
        test: { state: 'delivered', reason: null, at: '2026-12-25T00:00:00Z' },
        setup: { ...now.setup, arrived: 'seen' },
      };
      return json({ ok: true });
    }
    if (path === '/api/admin/whatsapp/live') {
      now = { ...now, real_messages: (route.request().postDataJSON() as { live: boolean }).live };
      return json({ ok: true });
    }
    if (path === '/api/admin/whatsapp/setup') return json({ ok: true });
    if (path === '/api/admin/integrations') {
      return json({
        ok: true,
        data_mode: 'real',
        real_mode_confirmed_at: null,
        real_mode_eligible: { ok: true, checks: {}, reasons: [] },
        catalog: [
          {
            kind: 'whatsapp',
            providerId: 'meta_cloud',
            label: 'WhatsApp Business (Meta)',
            description: 'Sends by itself.',
            residency: 'india',
            allowedInRealMode: true,
            fields: [],
          },
        ],
        configs: [],
        resolved: { whatsapp: { provider_id: 'unconfigured', source: 'default' } },
        audit: [],
      });
    }
    if (path === `/api/admin/clinics/${CLINIC}/whatsapp`)
      return json({ ok: true, whatsapp: { enabled: false, monthly_limit: 1000 } });
    if (path === `/api/admin/clinics/${CLINIC}`) {
      return json({
        ok: true,
        clinic: {
          id: CLINIC,
          name: 'Test Clinic Alpha',
          slug: 'a',
          city: 'Testpur',
          state: null,
          timezone: 'Asia/Kolkata',
          data_region: 'ap-mumbai-1',
          created_at: '2026-12-20T00:00:00Z',
        },
        subscription: null,
        deal: null,
        plans: [],
        docks: [],
        members: [],
        checks: [],
        requests: [],
        scribe: {
          live: false,
          eval_run_id: null,
          changed_at: null,
          latest_eval: null,
          recent_evals: [],
        },
      });
    }
    return route.fulfill({ status: 404, json: { ok: false, error: 'Not mocked' } });
  });
  return sent;
}
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('starts with what is missing, and nothing can be sent or allowed yet', async ({ page }) => {
  const sent = await stand(page, NEW);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/system');
  const list = page.getByRole('list', { name: 'WhatsApp set-up' });
  await expect(list.getByRole('listitem')).toHaveCount(7);
  await expect(list.getByText('Not possible yet: the keys are not saved')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send a test message' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Allow real messages' })).toBeDisabled();
  await expect(list.getByRole('button', { name: /^Mark as done: AnAtom’s number/ })).toBeDisabled();
  await list.getByRole('button', { name: /^Mark as done: Business/ }).press('Enter');
  await expect
    .poll(() => sent)
    .toEqual([
      { method: 'PUT', path: '/api/admin/whatsapp/setup', body: { step: 'business', done: true } },
    ]);
  expect(await fits(page)).toBe(true);
});

test('copies the address and the texts, sends a test, and allows real messages', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const sent = await stand(page, READY);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/system');
  const copied = () => page.evaluate(() => navigator.clipboard.readText());
  await page.getByRole('button', { name: 'Copy the callback address' }).click();
  expect(await copied()).toBe(READY.setup.webhook_url);

  await page.getByRole('button', { name: 'Show the texts' }).press('Enter');
  await page
    .getByRole('button', { name: 'Copy the message, Hindi, soma_report_ready' })
    .press('Enter');
  expect(await copied()).toBe('आपकी रिपोर्ट {{1}} में तैयार है।');
  expect(await fits(page)).toBe(true);

  await page.getByRole('button', { name: 'Send a test message' }).press('Enter');
  await expect(page.getByText('The test message arrived.')).toBeVisible();

  await page.getByRole('button', { name: 'Allow real messages' }).press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Not done yet: Meta’s approval of the texts.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Allow real messages' }).click();
  await expect(page.getByRole('button', { name: 'Stop real messages' })).toBeVisible();
  expect(sent.map((r) => r.path)).toEqual(['/api/admin/whatsapp/test', '/api/admin/whatsapp/live']);
  expect(sent[1]?.body).toEqual({ live: true, confirm: true });
});

for (const [name, setup, words, usable] of [
  ['not connected', NEW, 'account is not connected', false],
  ['no yes', READY, 'real messages are not allowed', false],
  ['allowed', { ...READY, real_messages: true }, 'Sending by hand always works.', true],
] as const) {
  test(`with real data the clinic’s switch says why: ${name}`, async ({ page }) => {
    await stand(page, setup);
    await page.goto(`/clinics/${CLINIC}`);
    const section = page.getByRole('region', { name: 'Automatic WhatsApp messages' });
    await expect(section).toContainText(words);
    const toggle = section.getByRole('switch', { name: 'Automatic WhatsApp messages' });
    await expect(toggle).toBeEnabled({ enabled: usable });
    if (usable) await expect(section).not.toContainText('Only test numbers');
  });
}
