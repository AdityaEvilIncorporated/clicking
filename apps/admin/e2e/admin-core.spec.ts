import { expect, test } from '@playwright/test';

const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';
const PLAN_ID = '00000000-0000-4000-8000-000000000001';
const REQ_ID = '00000000-0000-4000-8000-000000000901';
const DEAL = {
  id: '00000000-0000-4000-8000-000000000701',
  version: 1,
  effective_from: '2026-12-20T00:00:00Z',
  template_plan_id: PLAN_ID,
  name: 'Growth',
  billing_period: 'monthly',
  amount_paise: 249900,
  monthly_price_paise: 249900,
  gst: 'none',
  setup_fee_paise: 0,
  discount_paise: 0,
  discount_ends_on: null,
  features: { 'ambient-scribe': { addon_price_paise: null, limits: { consults: 600 } } },
  trial_ends_on: null,
  starts_on: '2026-12-20',
  renews_on: null,
};

test('Super Admin B1-B4: 2FA sign-in, overview, onboard, dock switchboard, scribe gate, and requests', async ({
  page,
}) => {
  let authed = false;
  let appointmentsOn = false;
  let reqStatus: 'open' | 'approved' | 'declined' = 'open';
  const dealPayloads: unknown[] = [];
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
          clinics_to_open: [
            { clinic_id: CLINIC_ID, clinic_name: 'Test Clinic South', waiting_for: 'price' },
            { clinic_id: 'c-east', clinic_name: 'Test Clinic East', waiting_for: 'agreement' },
          ],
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
              active_docks_count: appointmentsOn ? 3 : 2,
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
            status: 'active',
            starts_at: '2026-12-20T00:00:00Z',
            ends_at: null,
          },
          deal: DEAL,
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
              id: 'lab-lite',
              name: 'Lab Lite',
              tier: 'mvp',
              description: 'Lab orders',
              enabled: true,
              source: 'plan',
              expires_at: null,
              reason: null,
              meter_used: 0,
              meter_limit: null,
            },
            {
              id: 'appointments',
              name: 'Appointments',
              tier: 'v2',
              description: 'Booked visits',
              enabled: appointmentsOn,
              source: appointmentsOn ? 'admin' : 'off',
              expires_at: null,
              reason: null,
              meter_used: 0,
              meter_limit: null,
            },
          ],
          members: [],
          checks: [],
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

    if (path === `/api/admin/clinics/${CLINIC_ID}/deals` && method === 'POST') {
      dealPayloads.push(JSON.parse(route.request().postData() ?? '{}'));
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, version: 2, enabled_docks: ['ambient-scribe'] }),
      });
    }

    if (path === `/api/admin/clinics/${CLINIC_ID}/deals`) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          versions: [{ ...DEAL, notes: null, state: 'current' }],
          features: [
            {
              id: 'ambient-scribe',
              name: 'Ambient Scribe',
              meters: [{ key: 'consults', label: 'Scribed consultations' }],
            },
            { id: 'billing', name: 'Billing', meters: [] },
          ],
          templates: [
            {
              id: PLAN_ID,
              name: 'Growth',
              monthly_price_paise: 249900,
              features: { billing: { addon_price_paise: null, limits: {} } },
            },
          ],
        }),
      });
    }

    if (path === `/api/admin/clinics/${CLINIC_ID}/docks/appointments` && method === 'PUT') {
      const body = JSON.parse(route.request().postData() ?? '{}') as { enabled: boolean | null };
      togglePayloads.push(body);
      appointmentsOn = Boolean(body.enabled);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          dock_id: 'appointments',
          enabled_docks: appointmentsOn ? ['ambient-scribe', 'appointments'] : ['ambient-scribe'],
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
  await page.getByLabel('Admin email').fill('superadmin@example.test');
  await page.getByRole('button', { name: 'Send Sign-In Code' }).click();
  await page.getByLabel('6-digit email code').fill('123456');
  await page.getByRole('button', { name: 'Continue to 2FA' }).click();

  for (let i = 0; i < 6; i += 1) {
    await page.getByLabel(`Authenticator digit ${i + 1}`).fill(String((i + 1) % 10));
  }
  await page.getByRole('button', { name: 'Sign in' }).click();

  // B2: Overview KPIs.
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.getByText('Active clinics')).toBeVisible();
  // T-184: a clinic that its owner added waits for its price, then for the owner.
  const toOpen = page.getByRole('region', { name: 'Clinics not open yet' });
  await expect(toOpen).toContainText('Set its price and ask its owner to agree');
  await expect(toOpen).toContainText('Waiting for its owner to agree');

  // B3a: Clinics directory.
  await page.getByRole('link', { name: 'Clinics' }).click();
  await expect(page.getByRole('heading', { name: 'Clinics', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Test Clinic Alpha' }).first().click();

  // B3: Dock switchboard + disabled Ambient Scribe gate + the clinic's menu.
  await expect(page.getByRole('heading', { name: 'Test Clinic Alpha' })).toBeVisible();
  const scribeSwitch = page.getByRole('switch', { name: 'Ambient Scribe Live' });
  await expect(scribeSwitch).toBeDisabled();
  await expect(page.getByText('Voice test not passed.')).toBeVisible();

  // T-123: past lab results stay readable, and the words say so.
  await page.getByRole('switch', { name: 'Lab Lite' }).click();
  await expect(page.getByText('Past lab results can still be read')).toBeVisible();
  await expect(page.getByText('will not see this feature or the records')).toHaveCount(0);
  await page.getByRole('button', { name: 'Keep it on' }).click();

  const apptSwitch = page.getByRole('switch', { name: 'Appointments' });
  await expect(apptSwitch).toHaveAttribute('aria-checked', 'false');
  await apptSwitch.click();
  await expect(apptSwitch).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('[data-dock-item="appointments"]')).toBeVisible();

  // Switching off says what is hidden before it happens.
  await apptSwitch.click();
  await expect(page.getByText('Nothing is deleted')).toBeVisible();
  await page.getByRole('button', { name: 'Switch off' }).click();
  await expect(apptSwitch).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('[data-dock-item="appointments"]')).toHaveCount(0);
  expect(togglePayloads).toEqual([
    { enabled: true, source: 'override' },
    { enabled: false, source: 'override' },
  ]);

  // T-094: the clinic's own deal, saved as a new version.
  await page.getByRole('tab', { name: 'Deal and billing' }).click();
  await page.getByLabel(/^Agreed amount/).fill('1999.50');
  await page.getByLabel('Ambient Scribe: Scribed consultations').fill('300');
  await page.getByRole('checkbox', { name: 'Billing' }).check();
  await page.getByLabel('Add-on price for Billing').fill('250');
  await page.getByRole('button', { name: 'Save Deal' }).click();
  await expect(page.getByText('Deal saved')).toBeVisible();
  expect(dealPayloads).toHaveLength(1);
  expect(dealPayloads[0]).toMatchObject({
    based_on_version: 1,
    effective_on: null,
    amount_paise: 199950,
    features: {
      'ambient-scribe': { addon_price_paise: null, limits: { consults: 300 } },
      billing: { addon_price_paise: 25000, limits: {} },
    },
  });

  // B4: Requests inbox.
  await page.getByRole('link', { name: /Requests/ }).click();
  await expect(page.getByRole('heading', { name: 'Lab Lite Request' })).toBeVisible();
  await page.getByRole('button', { name: 'Approve, included' }).click();
  await expect(page.getByText('Switched on for the clinic')).toBeVisible();
});
