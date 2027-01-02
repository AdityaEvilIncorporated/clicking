import { expect, test, type Page } from '@playwright/test';

/* T-182: AnAtom's details, asking a clinic's owner to agree, and the record. The API is stood in for. */

const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const DEAL = {
  id: '00000000-0000-4000-8000-000000000701',
  version: 1,
  effective_from: '2026-12-20T00:00:00Z',
  template_plan_id: null,
  name: 'Growth',
  billing_period: 'monthly',
  amount_paise: 1500000,
  monthly_price_paise: 1500000,
  gst: 'none',
  setup_fee_paise: 500000,
  discount_paise: 0,
  discount_ends_on: null,
  features: {},
  trial_ends_on: null,
  starts_on: '2027-01-05',
  renews_on: null,
};
const doc = (months: string) => ({
  version: 'test-v1',
  title: 'Agreement between Test Clinic Alpha and AnAtom Labs for Soma',
  first: [{ title: 'What you pay', blocks: [{ rows: [['This price stays for', months]] }] }],
  terms: [{ title: '1. Who this is between', blocks: [{ p: 'AnAtom Labs and the clinic.' }] }],
  statement: 'I have read this agreement.',
  voice: null,
});

async function stand(page: Page) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  const state = { details: null as object | null, asked: null as object | null, agreed: false };
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const { pathname: path, searchParams } = new URL(request.url());
    const method = request.method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (path === '/api/admin/whoami') {
      return json({ ok: true, userId: 'admin-1', twoFactor: true, level: 'super_admin' });
    }
    if (path === '/api/admin/requests') return json({ ok: true, requests: [] });
    if (path === `/api/admin/clinics/${CLINIC}`) {
      return json({
        ok: true,
        clinic: {
          id: CLINIC,
          name: 'Test Clinic Alpha',
          slug: 'test-clinic-alpha',
          city: 'Testpur',
          state: null,
          timezone: 'Asia/Kolkata',
          data_region: 'ap-mumbai-1',
          created_at: '2026-12-20T00:00:00Z',
        },
        subscription: {
          id: 's',
          status: 'active',
          starts_at: '2026-12-20T00:00:00Z',
          ends_at: null,
        },
        deal: DEAL,
        plans: [],
        docks: [],
        members: [],
        invites: [],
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
    if (path === `/api/admin/clinics/${CLINIC}/deals`) {
      return json({
        ok: true,
        versions: [{ ...DEAL, notes: null, state: 'current' }],
        features: [],
        templates: [],
      });
    }
    if (method !== 'GET') {
      const body = JSON.parse(request.postData() ?? 'null') as object;
      sent.push({ method, path, body });
      if (path === '/api/admin/agreement-details') state.details = body;
      else state.asked = method === 'POST' ? { ...body, asked_at: '2027-01-02T08:00:00Z' } : null;
      return json({ ok: true });
    }
    if (path === `/api/admin/clinics/${CLINIC}/agreement`) {
      return json({
        ok: true,
        details: state.details,
        missing: state.details ? null : 'details',
        first: true,
        request: state.asked,
        preview: state.details
          ? doc(`${searchParams.get('price_fixed_months') ?? 12} months`)
          : null,
        deal_changed: false,
        agreed: state.agreed
          ? [
              {
                id: 'a1',
                text_version: 'test-v1',
                document: doc('12 months'),
                sha256: 'a'.repeat(64),
                email: 'owner@example.test',
                full_name: 'Dr Test Owner',
                clinic_address: 'Test Road 2, Testpur',
                voice_outside_india: null,
                ip_address: '203.0.113.9',
                browser: 'Test Browser',
                agreed_at: '2027-01-02T08:30:00Z',
                copy_emailed_at: '2027-01-02T08:30:01Z',
              },
            ]
          : [],
      });
    }
    return json({ ok: false, error: 'Not stubbed' }, 404);
  });
  return { sent, state };
}
const open = async (page: Page) => {
  await page.goto(`/clinics/${CLINIC}`);
  await page.getByRole('tab', { name: 'Deal and billing' }).click();
  return page.getByRole('region', { name: 'Agreement' });
};

test('fills in AnAtom’s details once, reads the agreement, asks and takes it back', async ({
  page,
}) => {
  const { sent } = await stand(page);
  const section = await open(page);
  await expect(section.getByRole('button', { name: 'Ask the owner to agree' })).toHaveCount(0);
  await section.getByRole('button', { name: 'Save details' }).click();
  await expect(section.getByRole('alert')).toContainText('Fill in everything except the GSTIN.');
  for (const [label, value] of [
    ['Full name of AnAtom’s owner', 'Test Provider'],
    ['Address', 'Test Street 1, Testpur'],
    ['Phone', '+91 90000 00000'],
    ['Email', 'provider@example.test'],
    ['Courts that decide a dispute, for example a city', 'Testpur'],
  ] as const) {
    await section.getByLabel(label, { exact: true }).fill(value);
  }
  await section.getByRole('button', { name: 'Save details' }).click();

  await section.getByLabel('Months the price stays the same').fill('6');
  await section.getByRole('button', { name: 'Read what the owner sees' }).click();
  await expect(section.getByText('6 months')).toBeVisible();
  await section.getByRole('button', { name: 'Ask the owner to agree' }).click();
  await expect(section.getByText(/^Waiting for the clinic’s owner since/)).toBeVisible();
  await expect(section.getByRole('button', { name: /^Ask/ })).toHaveCount(0);
  expect(sent[1]).toEqual({
    method: 'POST',
    path: `/api/admin/clinics/${CLINIC}/agreement`,
    body: { price_fixed_months: 6, medicine_details_signed: false },
  });

  await section.getByRole('button', { name: 'Take it back' }).click();
  await expect(section.getByRole('button', { name: 'Ask the owner to agree' })).toBeVisible();
});

test('shows who agreed, when, and the record', async ({ page }) => {
  const { state } = await stand(page);
  state.details = { owner_name: 'Test Provider' };
  state.agreed = true;
  const section = await open(page);
  await expect(section.getByText('The owner has agreed to this deal.')).toBeVisible();
  await expect(section.getByText(/^Dr Test Owner agreed on 2 Jan 2027/)).toBeVisible();
  await section.getByRole('button', { name: 'Open the record' }).click();
  await expect(section.getByText('203.0.113.9')).toBeVisible();
});
