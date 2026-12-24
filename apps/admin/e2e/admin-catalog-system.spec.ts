import { expect, test } from '@playwright/test';

const PLAN_STARTER_ID = '00000000-0000-4000-8000-000000000001';
const PLAN_GROWTH_ID = '00000000-0000-4000-8000-000000000002';

test('T-039: /catalog Plans x Docks matrix + Create Plan (INR -> paise) + /system b6 Drug Master, AI Ops & Health', async ({
  page,
}) => {
  let plans = [
    {
      id: PLAN_STARTER_ID,
      key: 'starter',
      name: 'Starter',
      monthly_price_paise: 149900,
      active: true,
      dock_ids: ['ambient-scribe'],
      active_clinics_count: 1,
    },
    {
      id: PLAN_GROWTH_ID,
      key: 'growth',
      name: 'Growth',
      monthly_price_paise: 249900,
      active: true,
      dock_ids: ['ambient-scribe', 'reception-queue'],
      active_clinics_count: 2,
    },
  ];
  const docks = [
    {
      id: 'ambient-scribe',
      name: 'Ambient Scribe',
      tier: 'mvp',
      description: 'Extractive Hinglish AI scribe dock',
      plan_count: 2,
    },
    {
      id: 'reception-queue',
      name: 'Reception Queue',
      tier: 'mvp',
      description: 'Front desk queue & check-in',
      plan_count: 1,
    },
    {
      id: 'mini-pharmacy',
      name: 'Mini Pharmacy',
      tier: 'v2',
      description: 'FEFO pharmacy inventory',
      plan_count: 0,
    },
  ];

  const allDrugs = [
    {
      id: 'drug-1',
      brand_name: 'Dolo 650',
      generic_salt: 'paracetamol',
      strength: '650 mg',
      dosage_form: 'tablet',
      manufacturer: 'Synthetic Pharma',
      schedule: null,
      source: 'brand_csv',
      schedule_confirmed: true,
      aliases: ['dolo', 'dolo saadhe che sau'],
    },
    {
      id: 'drug-2',
      brand_name: 'Azee 500',
      generic_salt: 'azithromycin',
      strength: '500 mg',
      dosage_form: 'tablet',
      manufacturer: 'Synthetic Pharma',
      schedule: 'H1',
      source: 'brand_csv',
      schedule_confirmed: true,
      aliases: ['azee', 'azithro'],
    },
  ];

  let capturedCreatePlanBody: Record<string, unknown> | null = null;
  let capturedToggleBody: Record<string, unknown> | null = null;

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === '/api/admin/whoami') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, userId: 'admin-1', twoFactor: true }),
      });
    }

    if (path === '/api/admin/overview') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          kpis: {
            total_clinics: 3,
            active_clinics: 3,
            mrr_paise: 649700,
            pending_requests: 0,
            monthly_cogs_paise: 12000,
            cogs_guardrail_paise: 100000,
            scribe_live_clinics: 1,
            eval_runs_count: 1,
          },
          pending_requests: [],
          quota_alerts: [],
          plans: plans.map(({ id, key, name, monthly_price_paise, active }) => ({
            id,
            key,
            name,
            monthly_price_paise,
            active,
          })),
        }),
      });
    }

    if (path === '/api/admin/catalog' && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          plans,
          docks: docks.map((d) => ({
            ...d,
            plan_count: plans.filter((p) => p.dock_ids.includes(d.id)).length,
          })),
          plan_docks: [],
        }),
      });
    }

    if (path === `/api/admin/plans/${PLAN_STARTER_ID}/docks/reception-queue` && method === 'PUT') {
      const body = route.request().postDataJSON() as { enabled: boolean };
      capturedToggleBody = body;
      plans = plans.map((p) =>
        p.id === PLAN_STARTER_ID
          ? {
              ...p,
              dock_ids: body.enabled
                ? [...new Set([...p.dock_ids, 'reception-queue'])]
                : p.dock_ids.filter((id) => id !== 'reception-queue'),
            }
          : p,
      );
      const updated = plans.find((p) => p.id === PLAN_STARTER_ID);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          plan_id: PLAN_STARTER_ID,
          dock_id: 'reception-queue',
          enabled: body.enabled,
          dock_ids: updated?.dock_ids ?? [],
        }),
      });
    }

    if (path === '/api/admin/plans' && method === 'POST') {
      const body = route.request().postDataJSON() as {
        key: string;
        name: string;
        monthly_price_paise: number;
        active: boolean;
        dock_ids: string[];
      };
      capturedCreatePlanBody = body;
      const newPlan = {
        id: '00000000-0000-4000-8000-000000000003',
        key: body.key,
        name: body.name,
        monthly_price_paise: body.monthly_price_paise,
        active: body.active,
        dock_ids: body.dock_ids,
        active_clinics_count: 0,
      };
      plans = [...plans, newPlan];
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, plan: newPlan }),
      });
    }

    if (path === '/api/admin/integrations' && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data_mode: 'synthetic',
          real_mode_confirmed_at: null,
          real_mode_eligible: {
            ok: false,
            checks: {
              india_ai_configured: false,
              india_ai_tested: false,
              scribe_eval_passed: true,
              no_synthetic_providers: true,
            },
            reasons: ['Configure an India-only AI provider (vertex or azure_bedrock)'],
          },
          catalog: [],
          configs: [],
          resolved: {
            ai: { provider_id: 'mock', source: 'default' },
            storage: { provider_id: 'postgres', source: 'default' },
            realtime: { provider_id: 'postgres', source: 'default' },
            whatsapp: { provider_id: 'wa_me', source: 'default' },
            email: { provider_id: 'dev_display', source: 'default' },
          },
          audit: [
            {
              id: 'ev-1',
              actor_user_id: 'admin-1',
              action: 'plan.dock_updated',
              target: `plan:${PLAN_STARTER_ID}:reception-queue`,
              metadata: { enabled: true },
              created_at: '2026-12-21T10:00:00Z',
            },
          ],
        }),
      });
    }

    if (path === '/api/admin/system/ai-ops' && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          summary: {
            total_runs: 1,
            passing_runs: 1,
            latest_f1: 0.96,
            best_f1: 0.96,
            total_hallucinated_rows: 0,
            latest_passing_run: null,
            scribe_live_clinics: 1,
            gate_threshold: { min_f1: 0.92, max_hallucinated_rows: 0 },
          },
          runs: [
            {
              id: 'run-1',
              clinic_id: 'clinic-1',
              clinic_name: 'Test Clinic Alpha',
              dataset: 'owner_clips',
              provider: 'vertex',
              ai_mode: 'vertex_mumbai',
              cases: 40,
              tp: 48,
              fp: 2,
              fn: 2,
              predicted_rows: 50,
              hallucinated_rows: 0,
              pipeline_version: 'v1.0.0',
              has_report_hash: true,
              recorded_at: '2026-12-21T09:00:00Z',
              f1: 0.96,
              passes_gate: true,
            },
          ],
          health: {
            data_mode: 'synthetic',
            scribe_live_clinics: 1,
            total_clinics: 3,
            pending_requests: 0,
            audit_events_count: 1,
          },
        }),
      });
    }

    if (path === '/api/admin/system/drugs' && method === 'GET') {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const sched = url.searchParams.get('schedule') ?? 'all';
      const filtered = allDrugs.filter((d) => {
        if (sched === 'otc' && d.schedule !== null) return false;
        if (sched !== 'all' && sched !== 'otc' && d.schedule !== sched) return false;
        if (!q) return true;
        return (
          d.brand_name.toLowerCase().includes(q) ||
          d.generic_salt.toLowerCase().includes(q) ||
          d.aliases.some((a) => a.toLowerCase().includes(q))
        );
      });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          stats: {
            total_drugs: 2,
            total_salts: 2,
            total_aliases: 4,
            schedule_counts: { H: 0, H1: 1, X: 0, otc: 1 },
          },
          items: filtered,
          page: 1,
          page_size: 20,
          total: filtered.length,
          total_pages: 1,
        }),
      });
    }

    if (path === '/api/admin/system/drugs/lists' && method === 'GET') {
      return route.fulfill({ status: 200, json: { ok: true, lists: [] } });
    }

    return route.fulfill({ status: 404, body: '{}' });
  });

  // Navigate to /catalog (Stitch b5)
  await page.goto('/');
  await page.getByRole('link', { name: 'Plans and features' }).click();
  await expect(page.getByRole('heading', { name: 'Plans and features' })).toBeVisible();

  // Toggle Reception Queue ON inside Starter plan.
  const cell = page.getByTestId('matrix-cell-starter-reception-queue');
  await expect(cell).toHaveText('OFF');
  await expect(cell).toHaveAttribute('aria-pressed', 'false');
  await cell.click();
  await expect(cell).toHaveText('Included');
  await expect(cell).toHaveAttribute('aria-pressed', 'true');
  expect(capturedToggleBody).toEqual({ enabled: true });

  // Open Create Plan modal, enter INR price 3499 -> paise 349900.
  await page.getByRole('button', { name: 'Create Plan' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Plan Name').fill('Pro Plus');
  await dialog.getByLabel('Monthly Price (INR ₹)').fill('3499');
  await expect(dialog.getByTestId('plan-price-paise-preview')).toContainText('3,49,900 paise');
  await dialog.getByRole('button', { name: 'Create Plan' }).click();
  await expect(dialog).toBeHidden();
  expect(capturedCreatePlanBody).toMatchObject({
    key: 'pro_plus',
    name: 'Pro Plus',
    monthly_price_paise: 349900,
    active: true,
  });

  // Check Plans Builder tab and Dock Catalog tab with tier badges.
  await page.getByRole('tab', { name: 'Plans', exact: true }).click();
  await expect(page.getByTestId('catalog-plans-builder')).toContainText('Pro Plus');
  await expect(page.getByTestId('catalog-plans-builder')).toContainText('₹3,499 / mo');

  await page.getByRole('tab', { name: 'All features' }).click();
  await expect(page.getByTestId('catalog-docks-overview')).toContainText('MVP');
  await expect(page.getByTestId('catalog-docks-overview')).toContainText('V2');

  // Navigate to /system (Stitch b6)
  await page.getByRole('link', { name: 'AI and connections' }).click();
  await expect(page.getByRole('heading', { name: 'AI and connections' })).toBeVisible();

  // AI Operations tab
  await page.getByRole('tab', { name: 'Voice tests' }).click();
  await expect(page.getByTestId('ai-ops-runs')).toContainText('Test Clinic Alpha');
  await expect(page.getByTestId('ai-ops-runs')).toContainText('96.0%');
  await expect(page.getByTestId('ai-ops-runs')).toContainText('Pass');

  // Indian Drug Master tab: stats + search + schedule filter
  await page.getByRole('tab', { name: 'Medicines' }).click();
  const drugPanel = page.getByTestId('drug-master-panel');
  await expect(drugPanel).toContainText('Dolo 650');
  await expect(drugPanel).toContainText('Azee 500');
  await drugPanel.getByLabel('Search drugs').fill('azithro');
  await drugPanel.getByRole('button', { name: 'Search' }).click();
  await expect(drugPanel).toContainText('Azee 500');
  await expect(drugPanel).not.toContainText('Dolo 650');

  // System Health & Audit tab
  await page.getByRole('tab', { name: 'Health' }).click();
  await expect(page.getByText('History entries')).toBeVisible();
  await expect(page.getByText('plan.dock_updated')).toBeVisible();
});
