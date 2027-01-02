import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { describeChange } from './pages/history/describe-change';
import { sectionsFor } from './sections';
import type {
  AdminAiOpsResponse,
  AdminCatalogResponse,
  AdminClinicDetail,
  AdminClinicListItem,
  AdminDockRequestItem,
  AdminDrugsResponse,
  AdminIntegrationsResponse,
  AdminOverviewResponse,
} from './lib/admin-api';

const OVERVIEW: AdminOverviewResponse = {
  ok: true,
  kpis: {
    total_clinics: 2,
    active_clinics: 2,
    mrr_paise: 499800,
    pending_requests: 1,
    monthly_cogs_paise: 12400,
    cogs_guardrail_paise: 100000,
    scribe_live_clinics: 1,
    eval_runs_count: 3,
  },
  pending_requests: [
    {
      id: 'req-1',
      clinic_id: 'clinic-1',
      clinic_name: 'Test Clinic Alpha',
      clinic_city: 'Bengaluru',
      dock_id: 'lab-lite',
      note: 'Need barcode print',
      status: 'open',
      created_at: '2026-12-20T09:00:00Z',
    },
  ],
  quota_alerts: [],
  plans: [
    { id: 'plan-1', key: 'growth', name: 'Growth', monthly_price_paise: 249900, active: true },
  ],
};

const CLINICS: AdminClinicListItem[] = [
  {
    id: 'clinic-1',
    name: 'Test Clinic Alpha',
    slug: 'test-clinic-alpha',
    city: 'Bengaluru',
    state: 'Karnataka',
    data_region: 'ap-mumbai-1',
    created_at: '2026-12-20T00:00:00Z',
    subscription_status: 'active',
    plan_id: 'plan-1',
    plan_name: 'Growth',
    monthly_price_paise: 249900,
    active_docks_count: 4,
    doctor_count: 2,
    staff_count: 3,
    month_consults: 240,
    scribe_live: false,
    latest_eval: null,
  },
];

const DETAIL: AdminClinicDetail = {
  ok: true,
  clinic: {
    id: 'clinic-1',
    name: 'Test Clinic Alpha',
    slug: 'test-clinic-alpha',
    city: 'Bengaluru',
    state: 'Karnataka',
    address: null,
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
  deal: {
    id: 'deal-1',
    version: 1,
    effective_from: '2026-12-20T00:00:00Z',
    template_plan_id: 'plan-1',
    name: 'Alpha deal',
    billing_period: 'quarterly',
    amount_paise: 600000,
    monthly_price_paise: 200000,
    gst: 'none',
    setup_fee_paise: 0,
    discount_paise: 0,
    discount_ends_on: null,
    features: {},
    trial_ends_on: null,
    starts_on: '2026-12-20',
    renews_on: null,
  },
  plans: OVERVIEW.plans,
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
      enabled: false,
      source: 'off',
      expires_at: null,
      reason: null,
      meter_used: 0,
      meter_limit: null,
    },
  ],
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
};

const REQUESTS: AdminDockRequestItem[] = [
  {
    id: 'req-1',
    clinic_id: 'clinic-1',
    clinic_name: 'Test Clinic Alpha',
    clinic_city: 'Bengaluru',
    dock_id: 'lab-lite',
    dock_name: 'Lab Lite',
    dock_tier: 'v2',
    plan_name: 'Growth',
    monthly_price_paise: 249900,
    requested_by: 'user-1',
    note: 'Need CBC barcode print',
    status: 'open',
    created_at: '2026-12-20T09:00:00Z',
    resolved_at: null,
  },
];

describe('admin App (T-010, Stitch B1-B4)', () => {
  it('renders B1 Admin Login & mandatory TOTP 2FA gate when unauthenticated', () => {
    const html = renderToString(<App initialAuthState="unauthenticated" initialPath="/login" />);
    expect(html).toContain('Admin sign-in');
    expect(html).toContain('then your authenticator app');
    expect(html).toContain('Send sign-in code');

    const totpHtml = renderToString(
      <App initialAuthState="unauthenticated" initialLoginPhase="totp" initialPath="/login" />,
    );
    expect(totpHtml).toContain('Authenticator digit 1');
    expect(totpHtml).not.toContain('material-symbols-outlined');
  });

  it('renders B2 Overview with the admin menu and totals', () => {
    const html = renderToString(
      <App initialAuthState="authenticated" initialPath="/" initialOverview={OVERVIEW} />,
    );
    expect(html).toContain('aria-label="Admin navigation"');
    expect(html).toContain('Overview');
    expect(html).toContain('Active clinics');
    expect(html).toContain('AI and WhatsApp cost this month');
    expect(html).not.toContain('material-symbols-outlined');
  });

  it('renders B3a Clinics Directory and B3 Dock Switchboard with Scribe Gate disabled until eval passes', () => {
    const dirHtml = renderToString(
      <App initialAuthState="authenticated" initialPath="/clinics" initialClinics={CLINICS} />,
    );
    expect(dirHtml).toContain('Search clinic or city');
    expect(dirHtml).toContain('Test Clinic Alpha');

    const detailHtml = renderToString(
      <App
        initialAuthState="authenticated"
        initialPath="/clinics/clinic-1"
        initialClinicDetail={DETAIL}
      />,
    );
    expect(detailHtml).toContain('Features');
    expect(detailHtml).toContain('Alpha deal');
    expect(detailHtml).toContain('₹2,000');
    expect(detailHtml).toContain('Ambient Scribe Live');
    expect(detailHtml).toContain('Voice test not passed.');
    expect(detailHtml).toContain('Clinic menu');
    expect(detailHtml).toContain('The prescription checks have their own switches');
    expect(detailHtml).toContain('disabled=""');
  });

  it('renders B4 Requests Inbox with 1-click decision actions', () => {
    const html = renderToString(
      <App initialAuthState="authenticated" initialPath="/requests" initialRequests={REQUESTS} />,
    );
    expect(html).toContain('Lab Lite Request');
    expect(html).toContain('Approve, included');
    expect(html).toContain('Grant 14-Day Trial');
    expect(html).toContain('Decline');
    expect(html).not.toContain('₹499');
  });

  it('renders B6 System & Integrations with write-only secret hints and Real Mode guard', () => {
    const integrations: AdminIntegrationsResponse = {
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
      catalog: [
        {
          kind: 'ai',
          providerId: 'gemini_dev',
          label: 'Google AI Studio (gemini-2.5-flash)',
          description: 'Synthetic only',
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
      ],
      configs: [
        {
          kind: 'ai',
          provider_id: 'gemini_dev',
          enabled: true,
          settings: { modelId: 'gemini-2.5-flash' },
          secret_hints: { apiKey: '…9876' },
          has_secret: true,
          version: 2,
          updated_at: '2026-12-20T11:00:00Z',
        },
      ],
      resolved: {
        ai: { provider_id: 'gemini_dev', source: 'config' },
        storage: { provider_id: 'memory', source: 'default' },
        realtime: { provider_id: 'postgres', source: 'default' },
        whatsapp: { provider_id: 'wa_me', source: 'default' },
        email: { provider_id: 'dev_display', source: 'default' },
      },
      audit: [],
    };
    const html = renderToString(
      <App
        initialAuthState="authenticated"
        initialPath="/system"
        initialIntegrations={integrations}
      />,
    );
    expect(html).toContain('AI and connections');
    expect(html).toContain('Test or real data');
    expect(html).toContain('set · …9876');
    expect(html).toContain('AI scribe');
    expect(html).toContain('Email OTP');
    expect(html).not.toContain('material-symbols-outlined');
  });

  it('renders B5 Plans & Dock Catalog matrix with tier badges and Create Plan CTA (T-039)', () => {
    const catalog: AdminCatalogResponse = {
      ok: true,
      plans: [
        {
          id: 'plan-1',
          key: 'starter',
          name: 'Starter',
          monthly_price_paise: 149900,
          active: true,
          dock_ids: ['ambient-scribe'],
          active_clinics_count: 1,
        },
        {
          id: 'plan-2',
          key: 'growth',
          name: 'Growth',
          monthly_price_paise: 249900,
          active: true,
          dock_ids: ['ambient-scribe', 'reception-queue'],
          active_clinics_count: 2,
        },
      ],
      docks: [
        {
          id: 'ambient-scribe',
          name: 'Ambient Scribe',
          tier: 'mvp',
          description: 'AI Scribe dock',
          plan_count: 2,
        },
        {
          id: 'reception-queue',
          name: 'Reception Queue',
          tier: 'v1',
          description: 'Queue dock',
          plan_count: 1,
        },
      ],
      plan_docks: [],
    };
    const html = renderToString(
      <App initialAuthState="authenticated" initialPath="/catalog" initialCatalog={catalog} />,
    );
    expect(html).toContain('Plans and features');
    expect(html).toContain('Create plan');
    expect(html).toContain('Ambient Scribe');

    expect(html).toContain('Included');
    expect(html).toContain('OFF');
    expect(html).not.toContain('material-symbols-outlined');
  });

  it('accepts initialAiOps and initialDrugs on B6 /system without regressing Integrations tab (T-039)', () => {
    const integrations: AdminIntegrationsResponse = {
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
        reasons: [],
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
      audit: [],
    };
    const aiOps: AdminAiOpsResponse = {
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
      runs: [],
      health: {
        data_mode: 'synthetic',
        scribe_live_clinics: 1,
        total_clinics: 2,
        pending_requests: 0,
        audit_events_count: 5,
      },
    };
    const drugs: AdminDrugsResponse = {
      ok: true,
      stats: {
        total_drugs: 1,
        total_salts: 1,
        total_aliases: 2,
        schedule_counts: { H: 1, H1: 0, X: 0, otc: 0 },
      },
      items: [],
      page: 1,
      page_size: 20,
      total: 1,
      total_pages: 1,
    };
    const html = renderToString(
      <App
        initialAuthState="authenticated"
        initialPath="/system"
        initialIntegrations={integrations}
        initialAiOps={aiOps}
        initialDrugs={drugs}
      />,
    );
    expect(html).toContain('Voice tests');
    expect(html).toContain('Medicines');
    expect(html).toContain('Health');
    expect(html).toContain('Test or real data');
    expect(html).toContain('Switch to real data');
    expect(html).toContain('There is no way back to test data afterwards.');
    expect(html).not.toContain('material-symbols-outlined');
    // Real data stays real: nothing to click (T-141).
    const real = renderToString(
      <App
        initialAuthState="authenticated"
        initialPath="/system"
        initialIntegrations={{ ...integrations, data_mode: 'real' }}
        initialAiOps={aiOps}
        initialDrugs={drugs}
      />,
    );
    expect(real).toContain('This system stays on real data.');
    expect(real).not.toMatch(/Switch (back )?to/);
  });
});

describe('T-070: admin levels, Team, History and Safety', () => {
  it('shows each level only its own menu', () => {
    const keys = (level: 'super_admin' | 'editor' | 'support') =>
      sectionsFor(level).map((s) => s.key);
    expect(keys('super_admin')).toEqual([
      'overview',
      'clinics',
      'requests',
      'support',
      'catalog',
      'payments',
      'system',
      'team',
      'website',
      'legal',
      'history',
      'safety',
    ]);
    expect(keys('support')).toEqual(['clinics', 'requests', 'support', 'safety']);
    expect(keys('editor')).toEqual(['website', 'legal']);
  });

  it('opens nothing by address that the level may not see', () => {
    const support = renderToString(
      <App
        initialAuthState="authenticated"
        initialLevel="support"
        initialPath="/system"
        initialClinics={CLINICS}
      />,
    );
    expect(support).toContain('Search clinic or city');
    expect(support).not.toContain('Add clinic');
    expect(support).not.toContain('AI and connections');
    const editor = renderToString(
      <App initialAuthState="authenticated" initialLevel="editor" initialPath="/clinics" />,
    );
    expect(editor).toContain('Words, contact details and logo');
    expect(editor).not.toContain('Search clinic or city');
  });

  it('lets Support look at a clinic and decline a request, and nothing more', () => {
    const detail = renderToString(
      <App
        initialAuthState="authenticated"
        initialLevel="support"
        initialPath="/clinics/clinic-1"
        initialClinicDetail={DETAIL}
      />,
    );
    expect(detail).toContain('<fieldset disabled=""');
    const inbox = renderToString(
      <App
        initialAuthState="authenticated"
        initialLevel="support"
        initialPath="/requests"
        initialRequests={REQUESTS}
      />,
    );
    expect(inbox).toContain('Decline');
    expect(inbox).not.toContain('Approve, included');
    expect(inbox).not.toContain('Grant 14-Day Trial');
  });

  it('Team lists people, what they can do and open invitations', () => {
    const html = renderToString(
      <App
        initialAuthState="authenticated"
        initialPath="/team"
        initialPeople={{
          ok: true,
          people: [
            {
              user_id: 'u1',
              name: 'Test Founder',
              email: 'founder@example.test',
              level: 'super_admin',
              two_factor_enabled: true,
              is_you: false,
              is_first: true,
            },
            {
              user_id: 'u2',
              name: 'Test Second',
              email: 'second@example.test',
              level: 'super_admin',
              two_factor_enabled: true,
              is_you: true,
              is_first: false,
            },
          ],
          invites: [
            {
              id: 'i1',
              email: 'helper@example.test',
              level: 'support',
              expires_at: '2026-12-31T00:00:00Z',
              expired: false,
            },
          ],
        }}
      />,
    );
    expect(html).toContain('Invite someone');
    expect(html).toContain('Test Founder');
    expect(html).toContain('Everything except the safety locks');
    expect(html).toContain('Nobody can remove them');
    expect(html).toContain('Reset authenticator for Test Founder');
    expect(html).not.toContain('Change Test Founder');
    expect(html).toContain('Change Test Second');
    expect(html).toContain('helper@example.test');
  });

  it('Safety shows the state of each lock and has nothing to switch', () => {
    const html = renderToString(
      <App
        initialAuthState="authenticated"
        initialPath="/safety"
        initialSafety={{
          ok: true,
          locks: [
            { key: 'a', title: 'History cannot be changed', state: 'on', detail: 'Test' },
            { key: 'b', title: 'Recordings are deleted', state: 'problem', detail: 'Test' },
          ],
        }}
      />,
    );
    expect(html).toContain('Needs fixing');
    const main = html.slice(html.indexOf('<main'));
    expect(main).not.toMatch(/<(button|input|select)/);
  });

  it('History says old and new values in plain words', () => {
    expect(
      describeChange(
        { plan: 'Growth', status: 'active', ends_at: null },
        { plan: 'Growth', status: 'past_due', ends_at: null },
      ),
    ).toEqual(['Status: active to past due']);
    expect(describeChange(null, { monthly_price_paise: 149900, active: true })).toEqual([
      'Price a month: ₹1,499',
      'Active: on',
    ]);
    expect(describeChange({ level: 'editor' }, null)).toEqual(['Level: was Editor']);
    expect(describeChange({ enabled: true }, { enabled: true })).toEqual([]);
    expect(describeChange({ settings: {} }, { settings: {}, keys: { apiKey: 'changed' } })).toEqual(
      ['Keys: ApiKey changed'],
    );
  });
});
