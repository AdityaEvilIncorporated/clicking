import { expect, test } from '@playwright/test';

const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';
const PLAN_ID = '00000000-0000-4000-8000-000000000001';
const REQ_ID = '00000000-0000-4000-8000-000000000901';

test('Super Admin B1-B4: 2FA sign-in, overview, onboard, dock switchboard, scribe gate, and requests', async ({
  page,
}) => {
  let authed = false;
  let miniPharmacyOn = false;
  let reqStatus: 'open' | 'approved' | 'declined' = 'open';
  const togglePayloads: Array<{ enabled: boolean | null }> = [];

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === '/api/admin/whoami') {
      if (!authed) {
        return route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, code: 'UNAUTHENTICATED', error: 'Sign in required' }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, userId: 'admin-1', twoFactor: true }),
      });
    }

    if (path === '/api/auth/email-otp/send-verification-otp') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{"status":true}',
      });
    }
    if (path === '/api/auth/test-otp') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, otp: '123456', purpose: 'sign-in' }),
      });
    }
    if (path === '/api/auth/sign-in/email-otp') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ twoFactorRedirect: true, twoFactorMethods: ['totp'] }),
      });
    }
    if (path === '/api/auth/two-factor/verify-totp') {
      authed = true;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: true }),
      });
    }

    if (path === '/api/admin/overview') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          kpis: {
            total_clinics: 2,
            active_clinics: 2,
            mrr_paise: 499800,
            pending_requests: reqStatus === 'open' ? 1 : 0,
            monthly_cogs_paise: 28800,
            cogs_guardrail_paise: 100000,
            scribe_live_clinics: 0,
            eval_runs_count: 1,
          },
          pending_requests:
            reqStatus === 'open'
              ? [
                  {
                    id: REQ_ID,
                    clinic_id: CLINIC_ID,
                    clinic_name: 'Test Clinic Alpha',
                    clinic_city: 'Bengaluru',
                    dock_id: 'lab-lite',
                    note: 'Need CBC barcode print',
                    status: 'open',
                    created_at: '2026-12-20T09:00:00Z',
                  },
                ]
              : [],
          quota_alerts: [],
          plans: [
            {
              id: PLAN_ID,
              key: 'growth',
              name: 'Growth',
              monthly_price_paise: 249900,
              active: true,
            },
          ],
        }),
      });
    }

    if (path === '/api/admin/clinics' && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          clinics: [
            {
              id: CLINIC_ID,
              name: 'Test Clinic Alpha',
              slug: 'test-clinic-alpha',
              city: 'Bengaluru',
              state: 'Karnataka',
              data_region: 'ap-mumbai-1',
              created_at: '2026-12-20T00:00:00Z',
              subscription_status: 'active',
              plan_id: PLAN_ID,
              plan_name: 'Growth',
              monthly_price_paise: 249900,
              active_docks_count: miniPharmacyOn ? 3 : 2,
              doctor_count: 2,
              staff_count: 3,
              month_consults: 240,
              scribe_live: false,
              latest_eval: null,
            },
          ],
        }),
      });
    }

    if (path === `/api/admin/clinics/${CLINIC_ID}` && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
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
          subscription: {
            id: 'sub-1',
            plan_id: PLAN_ID,
            status: 'active',
            starts_at: '2026-12-20T00:00:00Z',
            ends_at: null,
          },
          plans: [
            {
              id: PLAN_ID,
              key: 'growth',
              name: 'Growth',
              monthly_price_paise: 249900,
              active: true,
            },
          ],
          docks: [
            {
              id: 'ambient-scribe',
              name: 'Ambient Scribe',
              tier: 'mvp',
              description: 'AI Scribe',
              enabled: true,
              source: 'plan',
              expires_at: null,
              reason: null,
              meter_used: 240,
              meter_limit: 600,
            },
            {
              id: 'mini-pharmacy',
              name: 'Mini Pharmacy',
              tier: 'v2',
              description: 'FEFO pharmacy',
              enabled: miniPharmacyOn,
              source: miniPharmacyOn ? 'admin' : 'off',
              expires_at: null,
              reason: null,
              meter_used: 0,
              meter_limit: null,
            },
          ],
          members: [],
          requests: [],
          scribe: {
            live: false,
            eval_run_id: null,
            changed_at: null,
            latest_eval: {
              id: 'eval-1',
              dataset: 'synthetic_gold',
              provider: 'mock',
              ai_mode: 'mock',
              cases: 50,
              tp: 85,
              fp: 1,
              fn: 0,
              predicted_rows: 86,
              hallucinated_rows: 0,
              pipeline_version: 'v1',
              recorded_at: '2026-12-20T09:00:00Z',
              f1: 0.9942,
              passes_gate: false,
            },
            recent_evals: [],
          },
        }),
      });
    }

    if (path === `/api/admin/clinics/${CLINIC_ID}/docks/mini-pharmacy` && method === 'PUT') {
      const body = JSON.parse(route.request().postData() ?? '{}') as { enabled: boolean | null };
      togglePayloads.push(body);
      miniPharmacyOn = Boolean(body.enabled);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          dock_id: 'mini-pharmacy',
          enabled_docks: miniPharmacyOn ? ['ambient-scribe', 'mini-pharmacy'] : ['ambient-scribe'],
        }),
      });
    }

    if (path === '/api/admin/requests') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          requests: [
            {
              id: REQ_ID,
              clinic_id: CLINIC_ID,
              clinic_name: 'Test Clinic Alpha',
              clinic_city: 'Bengaluru',
              dock_id: 'lab-lite',
              dock_name: 'Lab Lite',
              dock_tier: 'v2',
              plan_name: 'Growth',
              monthly_price_paise: 249900,
              requested_by: 'user-1',
              note: 'Need CBC barcode print',
              status: reqStatus,
              created_at: '2026-12-20T09:00:00Z',
              resolved_at: reqStatus === 'open' ? null : '2026-12-20T09:05:00Z',
            },
          ],
        }),
      });
    }

    if (path === `/api/admin/requests/${REQ_ID}/resolve` && method === 'POST') {
      reqStatus = 'approved';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, enabled_docks: ['ambient-scribe', 'lab-lite'] }),
      });
    }

    return route.continue();
  });

  // B1: Email OTP + mandatory 6-digit TOTP verification.
  await page.goto('/login');
  await page.getByPlaceholder('ops@clinicos.in').fill('superadmin@example.test');
  await page.getByRole('button', { name: 'Send Sign-In Code' }).click();
  await page.getByPlaceholder('000000').fill('123456');
  await page.getByRole('button', { name: 'Continue to 2FA' }).click();

  for (let i = 0; i < 6; i += 1) {
    await page.getByLabel(`Authenticator digit ${i + 1}`).fill(String((i + 1) % 10));
  }
  await page.getByRole('button', { name: 'Verify & Sign In' }).click();

  // B2: Overview KPIs.
  await expect(page.getByRole('heading', { name: 'Executive Command Overview' })).toBeVisible();
  await expect(page.getByText('Active Clinics')).toBeVisible();

  // B3a: Clinics directory.
  await page.getByRole('link', { name: 'Clinics' }).click();
  await expect(page.getByRole('heading', { name: 'Clinics Directory' })).toBeVisible();
  await page.getByRole('link', { name: 'Manage →' }).first().click();

  // B3: Dock switchboard + disabled Ambient Scribe gate + live sidebar preview.
  await expect(page.getByRole('heading', { name: 'Test Clinic Alpha' })).toBeVisible();
  const scribeSwitch = page.getByRole('switch', { name: 'Ambient Scribe Live' });
  await expect(scribeSwitch).toBeDisabled();
  await expect(page.getByText('Gate Blocked')).toBeVisible();

  const pharmSwitch = page.getByRole('switch', { name: 'Mini Pharmacy' });
  await expect(pharmSwitch).toHaveAttribute('aria-checked', 'false');
  await pharmSwitch.click();
  await expect(pharmSwitch).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('[data-dock-item="mini-pharmacy"]')).toBeVisible();

  await pharmSwitch.click();
  await expect(pharmSwitch).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('[data-dock-item="mini-pharmacy"]')).toHaveCount(0);
  expect(togglePayloads).toEqual([
    { enabled: true, source: 'override' },
    { enabled: false, source: 'override' },
  ]);

  // B4: Requests inbox.
  await page.getByRole('link', { name: /Requests/ }).click();
  await expect(page.getByRole('heading', { name: 'Lab Lite Request' })).toBeVisible();
  await page.getByRole('button', { name: 'Approve Included' }).click();
  await expect(page.getByText('Dock enabled live for clinic via SSE')).toBeVisible();
});
