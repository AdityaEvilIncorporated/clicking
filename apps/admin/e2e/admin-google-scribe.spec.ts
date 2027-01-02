// A clinic's paid Google voice: its switch, its limit and what must come first (T-095). The server is mocked.
import { expect, test, type Page } from '@playwright/test';

const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';

type Setting = {
  enabled: boolean;
  monthly_limit_inr: number | null;
  agreement_in_use: boolean;
  consent_in_use: boolean;
  memory_copy_off: boolean;
};

async function mockAdmin(
  page: Page,
  opts: { level?: string; google?: Partial<Setting> & Record<string, unknown> } = {},
) {
  const saves: Setting[] = [];
  const reads: string[] = [];
  let google = {
    enabled: false,
    monthly_limit_inr: null as number | null,
    agreement_in_use: false,
    consent_in_use: false,
    memory_copy_off: false,
    connected: true,
    model: 'gemini-3.5-flash',
    model_changed: false,
    test_passed: true,
    minutes_this_month: 42,
    spent_inr_this_month: 118,
    ...opts.google,
  };

  let voiceTest: Record<string, unknown> = {
    id: 'voice_test',
    off: false,
    reason: null,
    changed_at: null,
    changed_by: null,
  };
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    reads.push(path);
    // Anyone below Super Admin is refused here and reads their level from /access.
    const level = opts.level ?? 'super_admin';
    if (path === '/api/admin/whoami') {
      return level === 'super_admin'
        ? route.fulfill({ json: { ok: true, userId: 'admin-1', twoFactor: true } })
        : route.fulfill({ status: 403, json: { ok: false, code: 'FORBIDDEN', error: 'No' } });
    }
    if (path === '/api/admin/access/accept') return route.fulfill({ json: { ok: true } });
    if (path === '/api/admin/access') return route.fulfill({ json: { ok: true, level } });
    if (path === `/api/admin/clinics/${CLINIC_ID}`) {
      return route.fulfill({
        json: {
          ok: true,
          clinic: {
            id: CLINIC_ID,
            name: 'Test Clinic Alpha',
            slug: 'test-clinic-alpha',
            city: 'Bengaluru',
            state: 'Karnataka',
            timezone: 'Asia/Kolkata',
            data_region: 'ap-mumbai-1',
            created_at: '2026-12-20T00:00:00Z',
          },
          subscription: null,
          deal: null,
          plans: [],
          docks: [],
          members: [],
          checks: [voiceTest],
          requests: [],
          scribe: {
            live: false,
            eval_run_id: null,
            changed_at: null,
            latest_eval: null,
            recent_evals: [],
          },
        },
      });
    }
    if (path === `/api/admin/clinics/${CLINIC_ID}/checks/voice_test`) {
      const asked = route.request().postDataJSON() as { off: boolean; reason?: string };
      voiceTest = {
        ...voiceTest,
        ...asked,
        changed_at: '2027-01-02T05:31:00Z',
        changed_by: 'Test Founder',
      };
      return route.fulfill({ json: { ok: true, checks: [voiceTest] } });
    }
    if (path === `/api/admin/clinics/${CLINIC_ID}/google-scribe`) {
      if (method === 'PUT') {
        const asked = route.request().postDataJSON() as Setting;
        saves.push(asked);
        const all = asked.agreement_in_use && asked.consent_in_use && asked.memory_copy_off;
        google = { ...google, ...asked, enabled: asked.enabled && all };
      }
      return route.fulfill({ json: { ok: true, google } });
    }
    if (path === '/api/admin/google-scribe/check') {
      return route.fulfill({ json: { ok: true, accepted: true, problem: null } });
    }
    return route.fulfill({ status: 404, json: { ok: false, error: 'Not mocked' } });
  });
  return { saves, reads };
}

const NAME = 'Voice through paid Google';
const section = (page: Page) => page.getByRole('region', { name: NAME });
const toggle = (page: Page) => page.getByRole('switch', { name: NAME });

test('every step comes before the switch, by keyboard at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { saves } = await mockAdmin(page);
  await page.goto(`/clinics/${CLINIC_ID}`);

  await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
  await expect(toggle(page)).toBeDisabled();
  await expect(section(page)).toContainText('its staff may listen to a recording');
  await expect(section(page)).toContainText('about 42 minutes of sound and ₹118, tax included');

  await section(page).getByRole('button', { name: 'Check now' }).click();
  await expect(section(page)).toContainText('Google accepts the account.');

  for (const step of [/temporary copy/, /agreement signed/, /notice that names Google/]) {
    const tick = section(page).getByRole('button', { name: step });
    await tick.focus();
    await page.keyboard.press('Enter');
    await expect(tick).toHaveText('Not done yet');
  }
  await expect(toggle(page)).toBeDisabled();

  const limit = page.getByLabel('Most to spend in a month, in rupees');
  await limit.fill('20');
  await expect(page.getByText('Type a number from 50 to 20,000')).toBeVisible();
  await limit.fill('500');
  await limit.press('Enter');
  await expect(section(page)).toContainText('Limit saved.');

  await toggle(page).focus();
  await page.keyboard.press('Space');
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
  expect(saves.at(-1)).toEqual({
    enabled: true,
    monthly_limit_inr: 500,
    agreement_in_use: true,
    consent_in_use: true,
    memory_copy_off: true,
  });

  // Taking a tick away switches the clinic off, and the page says so.
  await section(page)
    .getByRole('button', { name: /agreement signed/ })
    .click();
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
  await expect(section(page)).toContainText('Voice switched off for this clinic.');

  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);
});

test('says when voice is refused although it is on, and can still be switched off', async ({
  page,
}) => {
  const on = {
    enabled: true,
    monthly_limit_inr: 500,
    agreement_in_use: true,
    consent_in_use: true,
    memory_copy_off: true,
  };
  await mockAdmin(page, { google: { ...on, test_passed: false } });
  await page.goto(`/clinics/${CLINIC_ID}`);
  await expect(section(page)).toContainText('so voice is refused for now');
  await expect(toggle(page)).toBeEnabled();
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
});

test('someone who is not a Super Admin gets nothing to change', async ({ page }) => {
  const { reads } = await mockAdmin(page, { level: 'support' });
  await page.goto(`/clinics/${CLINIC_ID}`);
  await expect(section(page)).toContainText('Only a Super Admin can see and change this.');
  await expect(toggle(page)).toHaveCount(0);
  expect(reads.filter((p) => /google/.test(p))).toEqual([]);
});

test('the voice test can be switched off with a reason, and voice then goes on (T-191)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { saves } = await mockAdmin(page, {
    google: {
      monthly_limit_inr: 500,
      agreement_in_use: true,
      consent_in_use: true,
      memory_copy_off: true,
      test_passed: false,
    },
  });
  await page.goto(`/clinics/${CLINIC_ID}`);
  await expect(toggle(page)).toBeDisabled();
  await section(page).getByRole('button', { name: 'Switch the test off' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('check every line of a voice draft');
  await expect(dialog.getByRole('button', { name: 'Switch off' })).toBeDisabled();
  await dialog.getByLabel(/^Reason/).fill('The doctor tried it and checks every line');
  await page.screenshot({ path: test.info().outputPath('voice-ask.png') });
  await dialog.getByRole('button', { name: 'Switch off' }).click();
  await expect(section(page)).toContainText('Reason: The doctor tried it and checks every line');
  await expect(toggle(page)).toBeEnabled();
  // Switching the test off changes nothing by itself.
  expect(saves).toEqual([]);
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
  await expect(section(page)).not.toContainText('voice is refused');
  await section(page).screenshot({ path: test.info().outputPath('voice-off.png') });

  await page.getByRole('tab', { name: 'Requests and safety' }).click();
  await expect(
    page.getByRole('region', { name: 'Safety checks' }).getByRole('switch', { name: /Voice test/ }),
  ).toHaveAttribute('aria-checked', 'false');

  await page.getByRole('tab', { name: 'Features' }).click();
  await section(page).getByRole('button', { name: 'Switch the test on' }).click();
  await expect(section(page)).toContainText('voice is refused for now');
});
