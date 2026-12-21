import { expect, test } from '@playwright/test';

const CATALOG = [
  {
    kind: 'ai',
    providerId: 'mock',
    label: 'Mock Scribe (Offline)',
    description: 'Zero-network deterministic mock.',
    residency: 'synthetic_only',
    allowedInRealMode: false,
    fields: [],
  },
  {
    kind: 'ai',
    providerId: 'gemini_dev',
    label: 'Google AI Studio (gemini-2.5-flash)',
    description: 'Synthetic data only. Blocked in Real mode.',
    residency: 'synthetic_only',
    allowedInRealMode: false,
    fields: [
      {
        name: 'modelId',
        label: 'Model ID',
        type: 'text',
        required: true,
        secret: false,
        defaultValue: 'gemini-2.5-flash',
      },
      {
        name: 'apiKey',
        label: 'AI Studio API Key',
        type: 'password',
        required: true,
        secret: true,
      },
    ],
  },
  {
    kind: 'storage',
    providerId: 'postgres',
    label: 'Postgres Object Store (Zero Extra Account)',
    description: 'Patient DB storage.',
    residency: 'india',
    allowedInRealMode: true,
    fields: [],
  },
  {
    kind: 'realtime',
    providerId: 'postgres',
    label: 'Postgres Outbox Polling (Zero Extra Account)',
    description: 'Event outbox SSE polling.',
    residency: 'india',
    allowedInRealMode: true,
    fields: [],
  },
  {
    kind: 'whatsapp',
    providerId: 'wa_me',
    label: 'wa.me Deep Links (Pilot Zero-Account)',
    description: 'Direct WhatsApp share links.',
    residency: 'local',
    allowedInRealMode: true,
    fields: [
      {
        name: 'defaultCountryCode',
        label: 'Default Country Code',
        type: 'text',
        required: true,
        secret: false,
        defaultValue: '91',
      },
    ],
  },
  {
    kind: 'email',
    providerId: 'dev_display',
    label: 'Dev OTP Display (Synthetic Only)',
    description: 'Synthetic test inbox.',
    residency: 'synthetic_only',
    allowedInRealMode: false,
    fields: [],
  },
];

test('T-028: Super Admin configures AI Studio, tests connection, saves masked secret, and scribe switches live', async ({
  page,
}) => {
  let savedAi = false;
  let testedAi = false;
  const fakeKey = 'AIzaSyE2eSyntheticSecret4321';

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
            total_clinics: 1,
            active_clinics: 1,
            mrr_paise: 249900,
            pending_requests: 0,
            monthly_cogs_paise: 0,
            cogs_guardrail_paise: 100000,
            scribe_live_clinics: 0,
            eval_runs_count: 0,
          },
          pending_requests: [],
          quota_alerts: [],
          plans: [],
        }),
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
              scribe_eval_passed: false,
              no_synthetic_providers: true,
            },
            reasons: ['Configure an India-only AI provider (vertex or azure_bedrock)'],
          },
          catalog: CATALOG,
          configs: savedAi
            ? [
                {
                  kind: 'ai',
                  provider_id: 'gemini_dev',
                  enabled: true,
                  settings: { modelId: 'gemini-2.5-flash' },
                  secret_hints: { apiKey: '…4321' },
                  has_secret: true,
                  version: 1,
                  updated_at: '2026-12-20T11:15:00Z',
                },
              ]
            : [],
          resolved: {
            ai: savedAi
              ? { provider_id: 'gemini_dev', source: 'config' }
              : { provider_id: 'mock', source: 'default' },
            storage: { provider_id: 'postgres', source: 'default' },
            realtime: { provider_id: 'postgres', source: 'default' },
            whatsapp: { provider_id: 'wa_me', source: 'default' },
            email: { provider_id: 'dev_display', source: 'default' },
          },
          audit: testedAi
            ? [
                {
                  id: 'ev-1',
                  actor_user_id: 'admin-1',
                  action: 'integration.saved',
                  target: 'ai:gemini_dev',
                  metadata: { enabled: true, secret_fields: ['apiKey'] },
                  created_at: '2026-12-20T11:15:00Z',
                },
              ]
            : [],
        }),
      });
    }

    if (path === '/api/admin/integrations/ai/test' && method === 'POST') {
      const body = route.request().postDataJSON() as {
        provider_id?: string;
        secrets?: { apiKey?: string };
      };
      expect(body.provider_id).toBe('gemini_dev');
      expect(body.secrets?.apiKey).toBe(fakeKey);
      testedAi = true;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          kind: 'ai',
          provider_id: 'gemini_dev',
          latency_ms: 14,
          detail: 'Synthetic generateContent probe succeeded (1 med extracted)',
        }),
      });
    }

    if (path === '/api/admin/integrations/ai' && method === 'PUT') {
      const body = route.request().postDataJSON() as {
        provider_id?: string;
        secrets?: { apiKey?: string };
      };
      expect(body.provider_id).toBe('gemini_dev');
      expect(body.secrets?.apiKey).toBe(fakeKey);
      savedAi = true;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          config: {
            kind: 'ai',
            provider_id: 'gemini_dev',
            enabled: true,
            settings: { modelId: 'gemini-2.5-flash' },
            secret_hints: { apiKey: '…4321' },
            has_secret: true,
            version: 1,
            updated_at: '2026-12-20T11:15:00Z',
          },
        }),
      });
    }

    return route.fulfill({ status: 404, body: '{}' });
  });

  await page.goto('/');
  await page.getByRole('link', { name: 'System & AI' }).click();

  await expect(page.getByRole('heading', { name: 'System, AI Ops & Integrations' })).toBeVisible();
  await expect(page.getByTestId('resolved-badge-ai')).toContainText('mock · default');

  const aiCard = page.getByTestId('integration-card-ai');
  await aiCard.getByLabel('Provider').selectOption('gemini_dev');
  await aiCard.getByLabel('AI Studio API Key').fill(fakeKey);

  // Test Connection passes via mocked fetch.
  await aiCard.getByRole('button', { name: 'Test Connection' }).click();
  await expect(aiCard).toContainText('Synthetic generateContent probe succeeded');

  // Save encrypts secret and displays write-only hint `set · …4321` (never plaintext).
  await aiCard.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('secret-hint-ai-apiKey')).toContainText('set · …4321');
  await expect(aiCard.getByLabel('AI Studio API Key')).toHaveValue('');
  await expect(page.getByTestId('resolved-badge-ai')).toContainText('gemini_dev · config');

  // Switch to AI Operations tab to verify active scribe provider switched live.
  await page.getByRole('button', { name: 'AI Operations' }).click();
  await expect(page.getByText('gemini_dev', { exact: true })).toBeVisible();
  await expect(page.getByText('Source: config · Mode: synthetic')).toBeVisible();

  // Switch to System Health & Audit tab to verify audit entry is visible without secrets.
  await page.getByRole('button', { name: 'System Health & Audit' }).click();
  await expect(page.getByText('integration.saved')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(fakeKey);
});
