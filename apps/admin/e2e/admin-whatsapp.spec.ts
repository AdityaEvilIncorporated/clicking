// The clinic's automatic WhatsApp switch (T-124). The server is mocked.
import { expect, test, type Page } from '@playwright/test';

const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';

async function mockAdmin(
  page: Page,
  opts: { provider?: string; level?: string; hints?: Record<string, string> } = {},
) {
  const saves: unknown[] = [];
  const reads: string[] = [];
  let whatsapp = { enabled: false, monthly_limit: 1000 };
  const provider = opts.provider ?? 'meta_cloud';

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
          checks: [],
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
    if (path === `/api/admin/clinics/${CLINIC_ID}/whatsapp`) {
      if (method === 'PUT') {
        whatsapp = route.request().postDataJSON() as typeof whatsapp;
        saves.push(whatsapp);
      }
      return route.fulfill({ json: { ok: true, whatsapp } });
    }
    if (path === '/api/admin/integrations') {
      return route.fulfill({
        json: {
          ok: true,
          data_mode: 'synthetic',
          resolved: { whatsapp: { provider_id: provider, source: 'config' } },
          configs: [
            {
              kind: 'whatsapp',
              provider_id: provider,
              secret_hints: opts.hints ?? {
                testNumbers: '…0001',
                appSecret: '…abcd',
                webhookVerifyToken: '…efgh',
              },
            },
          ],
        },
      });
    }
    return route.fulfill({ status: 404, json: { ok: false, error: 'Not mocked' } });
  });
  return { saves, reads };
}

const section = (page: Page) => page.getByRole('region', { name: 'Automatic WhatsApp messages' });
const toggle = (page: Page) => page.getByRole('switch', { name: 'Automatic WhatsApp messages' });

test('on and off by keyboard at 390px, with the limit and its cost', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { saves } = await mockAdmin(page);
  await page.goto(`/clinics/${CLINIC_ID}`);

  await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
  await expect(section(page)).toContainText('up to ₹115 before tax (₹0.115 each)');
  await expect(section(page)).toContainText('A change takes up to 5 minutes.');
  await expect(section(page)).toContainText('Only test numbers get a message for now.');
  await expect(section(page)).toContainText('Sending by hand always works.');
  await expect(section(page)).not.toContainText('Still missing');

  await toggle(page).focus();
  await page.keyboard.press('Enter');
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
  expect(saves).toEqual([{ enabled: true, monthly_limit: 1000 }]);

  const limit = page.getByLabel('Most messages in a month');
  await limit.fill('30000');
  await expect(page.getByText('Type a number from 0 to 20,000')).toBeVisible();
  await limit.fill('2000');
  await limit.press('Enter');
  await expect(section(page)).toContainText('Limit saved.');
  await expect(section(page)).toContainText('up to ₹230 before tax');

  await toggle(page).focus();
  await page.keyboard.press('Space');
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
  expect(saves.at(-1)).toEqual({ enabled: false, monthly_limit: 2000 });

  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);
});

test('says what is missing and waits for Meta before it can be switched on', async ({ page }) => {
  await mockAdmin(page, { provider: 'wa_me' });
  await page.goto(`/clinics/${CLINIC_ID}`);
  await expect(section(page)).toContainText('Meta account is not connected');
  await expect(toggle(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Open Connections' }).click();
  await expect(page).toHaveURL(/\/system$/);
});

test('names the parts of the Meta connection that are not filled in', async ({ page }) => {
  await mockAdmin(page, { hints: {} });
  await page.goto(`/clinics/${CLINIC_ID}`);
  await expect(section(page)).toContainText('no test numbers are listed');
  await expect(section(page)).toContainText('the app secret and verify token');
});

test('someone who is not a Super Admin gets nothing to change', async ({ page }) => {
  const { reads } = await mockAdmin(page, { level: 'support' });
  await page.goto(`/clinics/${CLINIC_ID}`);
  await expect(section(page)).toContainText('Only a Super Admin can see and change this.');
  await expect(toggle(page)).toHaveCount(0);
  expect(reads.filter((p) => /whatsapp|integrations/.test(p))).toEqual([]);
});
