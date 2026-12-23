import { useEffect, useState } from 'react';
import { AdminKpiSkeleton, cn } from '@clinic-os/ui';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  Lock,
  Mail,
  MessageCircle,
  Radio,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  disableAdminIntegration,
  getAdminIntegrations,
  getAdminSystemAiOps,
  getAdminSystemDrugs,
  saveAdminIntegration,
  testAdminIntegration,
  updateAdminDataMode,
  type AdminAiOpsResponse,
  type AdminDataMode,
  type AdminDrugScheduleFilter,
  type AdminDrugsResponse,
  type AdminIntegrationKind,
  type AdminIntegrationsResponse,
  type AdminProviderConfig,
  type AdminProviderDescriptor,
} from '../lib/admin-api';

export interface SystemPageProps {
  initialData?: AdminIntegrationsResponse;
  initialAiOps?: AdminAiOpsResponse;
  initialDrugs?: AdminDrugsResponse;
}

type SystemTab = 'integrations' | 'ai' | 'drug' | 'health';

const KIND_META: Record<
  AdminIntegrationKind,
  { title: string; subtitle: string; icon: typeof Cpu }
> = {
  ai: {
    title: 'AI Scribe Pipeline',
    subtitle: 'Transcription & extraction model (Vertex Mumbai, Azure/Bedrock India, or AI Studio)',
    icon: Sparkles,
  },
  storage: {
    title: 'Object Storage',
    subtitle: 'Doctor signatures, letterhead assets & Rx PDFs (GCS asia-south1 or Postgres)',
    icon: Database,
  },
  realtime: {
    title: 'Realtime SSE',
    subtitle: 'Live queue & sidebar sync (Durable Object, Upstash Mumbai, or Postgres polling)',
    icon: Radio,
  },
  whatsapp: {
    title: 'WhatsApp Delivery',
    subtitle: 'Rx card sharing (pilot wa.me links or Meta Cloud API)',
    icon: MessageCircle,
  },
  email: {
    title: 'Email OTP',
    subtitle: 'Staff & Super Admin sign-in codes (ZeptoMail India, Brevo, or dev inbox)',
    icon: Mail,
  },
};

const KIND_ORDER: readonly AdminIntegrationKind[] = [
  'ai',
  'storage',
  'realtime',
  'whatsapp',
  'email',
];

interface CardDraft {
  providerId: string;
  settings: Record<string, string>;
  secrets: Record<string, string>;
}

function buildInitialDrafts(
  data: AdminIntegrationsResponse,
): Record<AdminIntegrationKind, CardDraft> {
  const out = {} as Record<AdminIntegrationKind, CardDraft>;
  for (const kind of KIND_ORDER) {
    const existing = data.configs.find((c) => c.kind === kind);
    const providers = data.catalog.filter((p) => p.kind === kind);
    const resolvedId = data.resolved[kind]?.provider_id;
    const initialProviderId =
      existing?.provider_id ??
      providers.find((p) => p.providerId === resolvedId)?.providerId ??
      providers[0]?.providerId ??
      '';
    const def = providers.find((p) => p.providerId === initialProviderId);
    const settings: Record<string, string> = {};
    if (def) {
      for (const f of def.fields) {
        if (f.secret) continue;
        const savedVal =
          existing?.provider_id === initialProviderId ? existing.settings[f.name] : undefined;
        settings[f.name] = typeof savedVal === 'string' ? savedVal : (f.defaultValue ?? '');
      }
    }
    out[kind] = { providerId: initialProviderId, settings, secrets: {} };
  }
  return out;
}

export function SystemPage({ initialData, initialAiOps, initialDrugs }: SystemPageProps) {
  const [tab, setTab] = useState<SystemTab>('integrations');
  const [data, setData] = useState<AdminIntegrationsResponse | null>(initialData ?? null);
  const [drafts, setDrafts] = useState<Record<AdminIntegrationKind, CardDraft> | null>(
    initialData ? buildInitialDrafts(initialData) : null,
  );
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<string | null>(null);
  const [confirmReal, setConfirmReal] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [cardBusy, setCardBusy] = useState<
    Partial<Record<AdminIntegrationKind, 'test' | 'save' | 'disable'>>
  >({});
  const [cardFeedback, setCardFeedback] = useState<
    Partial<Record<AdminIntegrationKind, { ok: boolean; message: string }>>
  >({});

  // Stitch b6 AI Ops state
  const [aiOps, setAiOps] = useState<AdminAiOpsResponse | null>(initialAiOps ?? null);
  const [aiOpsLoading, setAiOpsLoading] = useState(false);
  const [aiOpsError, setAiOpsError] = useState<string | null>(null);
  const [aiOpsAttempted, setAiOpsAttempted] = useState(Boolean(initialAiOps));

  // Stitch b6 Drug Master state
  const [drugs, setDrugs] = useState<AdminDrugsResponse | null>(initialDrugs ?? null);
  const [drugsLoading, setDrugsLoading] = useState(false);
  const [drugsError, setDrugsError] = useState<string | null>(null);
  const [drugsAttempted, setDrugsAttempted] = useState(Boolean(initialDrugs));
  const [drugQuery, setDrugQuery] = useState('');
  const [drugSchedule, setDrugSchedule] = useState<AdminDrugScheduleFilter>('all');
  const [drugPage, setDrugPage] = useState(1);

  async function loadAiOps() {
    setAiOpsLoading(true);
    setAiOpsError(null);
    setAiOpsAttempted(true);
    try {
      const res = await getAdminSystemAiOps();
      setAiOps(res);
    } catch (err) {
      setAiOpsError(err instanceof Error ? err.message : 'Unable to load AI eval metrics');
    } finally {
      setAiOpsLoading(false);
    }
  }

  async function loadDrugs(q: string, schedule: AdminDrugScheduleFilter, page: number) {
    setDrugsLoading(true);
    setDrugsError(null);
    setDrugsAttempted(true);
    try {
      const res = await getAdminSystemDrugs({ q, schedule, page, pageSize: 20 });
      setDrugs(res);
    } catch (err) {
      setDrugsError(err instanceof Error ? err.message : 'Unable to load drug master');
    } finally {
      setDrugsLoading(false);
    }
  }

  useEffect(() => {
    if ((tab === 'ai' || tab === 'health') && !aiOpsAttempted && !aiOpsLoading) {
      void loadAiOps();
    }
    if (tab === 'drug' && !drugsAttempted && !drugsLoading) {
      void loadDrugs(drugQuery, drugSchedule, drugPage);
    }
  }, [
    tab,
    aiOpsAttempted,
    aiOpsLoading,
    drugsAttempted,
    drugsLoading,
    drugQuery,
    drugSchedule,
    drugPage,
  ]);

  async function refresh(preserveDrafts = false) {
    if (!preserveDrafts) setLoading(true);
    setError(null);
    try {
      const res = await getAdminIntegrations();
      setData(res);
      if (!preserveDrafts) {
        setDrafts(buildInitialDrafts(res));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load integrations');
    } finally {
      if (!preserveDrafts) setLoading(false);
    }
  }

  useEffect(() => {
    if (!initialData) void refresh();
  }, [initialData]);

  function updateProviderSelection(kind: AdminIntegrationKind, providerId: string) {
    if (!data || !drafts) return;
    const existing = data.configs.find((c) => c.kind === kind);
    const def = data.catalog.find((p) => p.kind === kind && p.providerId === providerId);
    const settings: Record<string, string> = {};
    if (def) {
      for (const f of def.fields) {
        if (f.secret) continue;
        const savedVal =
          existing?.provider_id === providerId ? existing.settings[f.name] : undefined;
        settings[f.name] = typeof savedVal === 'string' ? savedVal : (f.defaultValue ?? '');
      }
    }
    setDrafts({
      ...drafts,
      [kind]: { providerId, settings, secrets: {} },
    });
    setCardFeedback((prev) => ({ ...prev, [kind]: undefined }));
  }

  function updateField(
    kind: AdminIntegrationKind,
    fieldName: string,
    value: string,
    secret: boolean,
  ) {
    if (!drafts) return;
    const cur = drafts[kind];
    setDrafts({
      ...drafts,
      [kind]: {
        ...cur,
        settings: secret ? cur.settings : { ...cur.settings, [fieldName]: value },
        secrets: secret ? { ...cur.secrets, [fieldName]: value } : cur.secrets,
      },
    });
  }

  async function onTestCard(kind: AdminIntegrationKind) {
    if (!drafts) return;
    const draft = drafts[kind];
    setCardBusy((prev) => ({ ...prev, [kind]: 'test' }));
    setCardFeedback((prev) => ({ ...prev, [kind]: undefined }));
    try {
      const res = await testAdminIntegration(kind, {
        provider_id: draft.providerId,
        settings: draft.settings,
        secrets: draft.secrets,
      });
      setCardFeedback((prev) => ({
        ...prev,
        [kind]: { ok: true, message: `${res.detail} (${res.latency_ms} ms)` },
      }));
      await refresh(true);
    } catch (err) {
      setCardFeedback((prev) => ({
        ...prev,
        [kind]: { ok: false, message: err instanceof Error ? err.message : 'Test failed' },
      }));
    } finally {
      setCardBusy((prev) => ({ ...prev, [kind]: undefined }));
    }
  }

  async function onSaveCard(kind: AdminIntegrationKind) {
    if (!drafts) return;
    const draft = drafts[kind];
    setCardBusy((prev) => ({ ...prev, [kind]: 'save' }));
    setCardFeedback((prev) => ({ ...prev, [kind]: undefined }));
    try {
      const res = await saveAdminIntegration(kind, {
        provider_id: draft.providerId,
        settings: draft.settings,
        secrets: draft.secrets,
      });
      setCardFeedback((prev) => ({
        ...prev,
        [kind]: {
          ok: true,
          message: `Saved ${res.config.provider_id} (v${res.config.version})`,
        },
      }));
      await refresh();
    } catch (err) {
      setCardFeedback((prev) => ({
        ...prev,
        [kind]: { ok: false, message: err instanceof Error ? err.message : 'Save failed' },
      }));
    } finally {
      setCardBusy((prev) => ({ ...prev, [kind]: undefined }));
    }
  }

  async function onDisableCard(kind: AdminIntegrationKind) {
    setCardBusy((prev) => ({ ...prev, [kind]: 'disable' }));
    setCardFeedback((prev) => ({ ...prev, [kind]: undefined }));
    try {
      await disableAdminIntegration(kind);
      setCardFeedback((prev) => ({
        ...prev,
        [kind]: { ok: true, message: 'Disabled (using default fallback)' },
      }));
      await refresh();
    } catch (err) {
      setCardFeedback((prev) => ({
        ...prev,
        [kind]: { ok: false, message: err instanceof Error ? err.message : 'Disable failed' },
      }));
    } finally {
      setCardBusy((prev) => ({ ...prev, [kind]: undefined }));
    }
  }

  async function onSwitchMode(nextMode: AdminDataMode) {
    setModeBusy(true);
    setError(null);
    try {
      await updateAdminDataMode({
        data_mode: nextMode,
        confirm_pilot_and_consent: nextMode === 'real' ? confirmReal : false,
      });
      setConfirmReal(false);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch data mode');
    } finally {
      setModeBusy(false);
    }
  }

  return (
    <div className="flex-1 p-gutter-xl max-w-6xl mx-auto w-full flex flex-col gap-gutter-xl">
      <header className="flex flex-wrap items-center justify-between gap-gutter-md">
        <div>
          <h1 className="font-headline text-headline-lg text-light-on-surface">
            System, AI Ops &amp; Integrations
          </h1>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            No-code India-resident provider switchboard, data mode guard, and platform audit trail.
          </p>
        </div>

        {data && (
          <div
            data-testid="data-mode-pill"
            className={cn(
              'px-gutter-md py-gutter-xs rounded-full font-label text-label-sm inline-flex items-center gap-gutter-xs border',
              data.data_mode === 'real'
                ? 'bg-safety-green-bg text-on-safety-green-bg border-safety-green/30'
                : 'bg-safety-amber-bg text-on-safety-amber-bg border-safety-amber/30',
            )}
          >
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            <span>
              {data.data_mode === 'real' ? 'Real Patient Mode · India-Only' : 'Synthetic Mode'}
            </span>
          </div>
        )}
      </header>

      {/* Stitch b6 Crisp Tabs */}
      <div className="border-b border-light-outline-variant flex items-center gap-gutter-lg">
        {(
          [
            { id: 'integrations', label: 'Integrations' },
            { id: 'ai', label: 'AI Operations' },
            { id: 'drug', label: 'Indian Drug Master' },
            { id: 'health', label: 'System Health & Audit' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={cn(
              'pb-gutter-sm border-b-2 font-label text-label-lg transition-colors duration-state-change',
              tab === t.id
                ? 'border-light-primary text-light-primary'
                : 'border-transparent text-light-on-surface-variant hover:text-light-on-surface',
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div
          role="alert"
          className="px-gutter-md py-gutter-sm rounded-lg bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm flex items-center gap-gutter-xs"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {loading && !data ? (
        <AdminKpiSkeleton cards={3} />
      ) : data && drafts ? (
        <>
          {tab === 'integrations' && (
            <section className="flex flex-col gap-gutter-xl">
              {/* Data Mode Guard Card */}
              <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card flex flex-col gap-gutter-md">
                <div className="flex flex-wrap items-start justify-between gap-gutter-md">
                  <div>
                    <h2 className="font-title text-title-md text-light-on-surface">
                      Data Mode &amp; India Residency Gate
                    </h2>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      {data.data_mode === 'synthetic'
                        ? 'Synthetic mode allows AI Studio (gemini_dev), mock providers, and dev OTP display for synthetic cases only.'
                        : 'Real mode enforces India-resident providers only (Vertex Mumbai / Azure+Bedrock India, GCS asia-south1 / Postgres) and blocks all dev/mock providers.'}
                    </p>
                  </div>
                  {data.data_mode === 'real' && (
                    <button
                      type="button"
                      disabled={modeBusy}
                      onClick={() => void onSwitchMode('synthetic')}
                      className="min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container-low disabled:opacity-50"
                    >
                      Switch back to Synthetic Mode
                    </button>
                  )}
                </div>

                {data.data_mode === 'synthetic' && (
                  <div className="bg-light-surface-container-low border border-light-outline-variant rounded-lg p-gutter-md flex flex-col gap-gutter-sm">
                    <p className="font-label text-label-sm text-light-on-surface">
                      Prerequisites to enable Real Patient Mode:
                    </p>
                    <ul className="grid grid-cols-1 md:grid-cols-2 gap-gutter-xs font-body text-body-sm">
                      <li className="flex items-center gap-gutter-xs">
                        <CheckCircle2
                          className={cn(
                            'w-4 h-4 shrink-0',
                            data.real_mode_eligible.checks.india_ai_configured &&
                              data.real_mode_eligible.checks.india_ai_tested
                              ? 'text-safety-green'
                              : 'text-light-outline',
                          )}
                        />
                        <span>India-only AI provider configured &amp; tested</span>
                      </li>
                      <li className="flex items-center gap-gutter-xs">
                        <CheckCircle2
                          className={cn(
                            'w-4 h-4 shrink-0',
                            data.real_mode_eligible.checks.scribe_eval_passed
                              ? 'text-safety-green'
                              : 'text-light-outline',
                          )}
                        />
                        <span>T-021 eval gate passed on owner clips (0% halluc, ≥ 92% F1)</span>
                      </li>
                    </ul>

                    <label className="flex items-start gap-gutter-sm pt-gutter-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={confirmReal}
                        onChange={(e) => setConfirmReal(e.target.checked)}
                        className="mt-0.5 rounded border-light-outline text-clinical-teal focus:ring-clinical-teal"
                      />
                      <span className="font-body text-body-sm text-light-on-surface">
                        I confirm the pilot agreement is signed, DPDP patient consent is live, and
                        no synthetic-only providers remain active.
                      </span>
                    </label>

                    <div className="flex flex-wrap items-center justify-between gap-gutter-sm pt-gutter-xs">
                      <span className="font-body text-body-sm text-light-on-surface-variant">
                        {data.real_mode_eligible.reasons[0] ?? 'All technical checks passed.'}
                      </span>
                      <button
                        type="button"
                        disabled={modeBusy || !confirmReal || !data.real_mode_eligible.ok}
                        onClick={() => void onSwitchMode('real')}
                        className="min-h-[40px] px-gutter-md rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm disabled:opacity-40 disabled:cursor-not-allowed transition-colors duration-state-change"
                      >
                        Switch to Real Mode
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* 5 Provider Cards */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg">
                {KIND_ORDER.map((kind) => {
                  const meta = KIND_META[kind];
                  const Icon = meta.icon;
                  const providers: AdminProviderDescriptor[] = data.catalog.filter(
                    (p) => p.kind === kind,
                  );
                  const draft = drafts[kind];
                  const existing: AdminProviderConfig | undefined = data.configs.find(
                    (c) => c.kind === kind,
                  );
                  const selectedDef = providers.find((p) => p.providerId === draft.providerId);
                  const resolved = data.resolved[kind];
                  const busy = cardBusy[kind];
                  const feedback = cardFeedback[kind];

                  return (
                    <article
                      key={kind}
                      data-testid={`integration-card-${kind}`}
                      className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card flex flex-col gap-gutter-md"
                    >
                      <div className="flex items-start justify-between gap-gutter-sm">
                        <div className="flex items-start gap-gutter-sm">
                          <div className="w-9 h-9 rounded-lg bg-light-surface-container flex items-center justify-center text-clinical-teal shrink-0">
                            <Icon className="w-4 h-4" aria-hidden="true" />
                          </div>
                          <div>
                            <h3 className="font-title text-title-md text-light-on-surface">
                              {meta.title}
                            </h3>
                            <p className="font-body text-body-sm text-light-on-surface-variant">
                              {meta.subtitle}
                            </p>
                          </div>
                        </div>

                        {resolved && (
                          <span
                            data-testid={`resolved-badge-${kind}`}
                            className={cn(
                              'px-gutter-sm py-0.5 rounded-full font-mono text-mono-sm shrink-0',
                              resolved.source === 'config'
                                ? 'bg-safety-green-bg text-on-safety-green-bg'
                                : resolved.source === 'env'
                                  ? 'bg-ai-indigo-soft text-ai-indigo'
                                  : 'bg-light-surface-container text-light-on-surface-variant',
                            )}
                          >
                            {resolved.provider_id} · {resolved.source}
                          </span>
                        )}
                      </div>

                      {/* Provider select */}
                      <div className="flex flex-col gap-gutter-xs">
                        <label
                          htmlFor={`provider-${kind}`}
                          className="font-label text-label-sm text-light-on-surface"
                        >
                          Provider
                        </label>
                        <select
                          id={`provider-${kind}`}
                          value={draft.providerId}
                          onChange={(e) => updateProviderSelection(kind, e.target.value)}
                          className="min-h-[40px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-md text-light-on-surface"
                        >
                          {providers.map((p) => (
                            <option
                              key={p.providerId}
                              value={p.providerId}
                              disabled={data.data_mode === 'real' && !p.allowedInRealMode}
                            >
                              {p.label}
                              {!p.allowedInRealMode ? ' (Synthetic only)' : ''}
                            </option>
                          ))}
                        </select>
                        {selectedDef && (
                          <p className="font-body text-body-sm text-light-on-surface-variant">
                            {selectedDef.description}
                          </p>
                        )}
                      </div>

                      {/* Schema-generated fields */}
                      {selectedDef && selectedDef.fields.length > 0 && (
                        <div className="flex flex-col gap-gutter-sm">
                          {selectedDef.fields.map((field) => {
                            const fieldId = `field-${kind}-${field.name}`;
                            const hint =
                              field.secret && existing?.provider_id === draft.providerId
                                ? existing.secret_hints[field.name]
                                : undefined;
                            const val = field.secret
                              ? (draft.secrets[field.name] ?? '')
                              : (draft.settings[field.name] ?? field.defaultValue ?? '');

                            return (
                              <div key={field.name} className="flex flex-col gap-gutter-xs">
                                <div className="flex items-center justify-between gap-gutter-xs">
                                  <label
                                    htmlFor={fieldId}
                                    className="font-label text-label-sm text-light-on-surface flex items-center gap-gutter-xs"
                                  >
                                    {field.secret && (
                                      <Lock
                                        className="w-3.5 h-3.5 text-light-outline"
                                        aria-hidden="true"
                                      />
                                    )}
                                    <span>{field.label}</span>
                                  </label>
                                  {hint && (
                                    <span
                                      data-testid={`secret-hint-${kind}-${field.name}`}
                                      className="font-mono text-mono-sm text-safety-green"
                                    >
                                      {`set · ${hint}`}
                                    </span>
                                  )}
                                </div>

                                {field.type === 'select' && field.options ? (
                                  <select
                                    id={fieldId}
                                    value={val}
                                    onChange={(e) =>
                                      updateField(kind, field.name, e.target.value, false)
                                    }
                                    className="min-h-[40px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-md text-light-on-surface"
                                  >
                                    {field.options.map((opt) => (
                                      <option key={opt.value} value={opt.value}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </select>
                                ) : field.type === 'textarea' ? (
                                  <textarea
                                    id={fieldId}
                                    rows={3}
                                    value={val}
                                    onChange={(e) =>
                                      updateField(kind, field.name, e.target.value, field.secret)
                                    }
                                    placeholder={
                                      hint
                                        ? `Leave blank to keep existing (${hint})`
                                        : field.placeholder
                                    }
                                    className="p-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-mono text-mono-sm text-light-on-surface"
                                  />
                                ) : (
                                  <input
                                    id={fieldId}
                                    type={field.secret ? 'password' : 'text'}
                                    autoComplete="off"
                                    value={val}
                                    onChange={(e) =>
                                      updateField(kind, field.name, e.target.value, field.secret)
                                    }
                                    placeholder={
                                      hint
                                        ? `Leave blank to keep existing (${hint})`
                                        : field.placeholder
                                    }
                                    className="min-h-[40px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-md text-light-on-surface"
                                  />
                                )}

                                {field.helpText && (
                                  <p className="font-body text-body-sm text-light-on-surface-variant">
                                    {field.helpText}
                                  </p>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {feedback && (
                        <div
                          role={feedback.ok ? 'status' : 'alert'}
                          className={cn(
                            'px-gutter-sm py-gutter-xs rounded-lg font-body text-body-sm',
                            feedback.ok
                              ? 'bg-safety-green-bg text-on-safety-green-bg'
                              : 'bg-safety-red-bg text-on-safety-red-bg',
                          )}
                        >
                          {feedback.message}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-gutter-sm pt-gutter-xs border-t border-light-outline-variant mt-auto">
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() => void onTestCard(kind)}
                          className="min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container-low disabled:opacity-50"
                        >
                          {busy === 'test' ? 'Testing…' : 'Test Connection'}
                        </button>

                        <div className="flex items-center gap-gutter-xs">
                          {existing?.enabled && (
                            <button
                              type="button"
                              disabled={Boolean(busy)}
                              onClick={() => void onDisableCard(kind)}
                              className="min-h-[40px] px-gutter-md rounded-lg border border-safety-red/40 text-safety-red font-label text-label-sm hover:bg-safety-red-bg/40 disabled:opacity-50"
                            >
                              {busy === 'disable' ? 'Disabling…' : 'Disable'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={Boolean(busy)}
                            onClick={() => void onSaveCard(kind)}
                            className="min-h-[40px] px-gutter-md rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm disabled:opacity-50 transition-colors duration-state-change"
                          >
                            {busy === 'save' ? 'Saving…' : 'Save'}
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}

          {tab === 'ai' && (
            <section className="flex flex-col gap-gutter-lg">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-gutter-md tabular-nums">
                <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Active AI Provider
                  </span>
                  <p className="font-title text-title-md text-light-on-surface mt-gutter-xs">
                    {data.resolved.ai?.provider_id ?? 'mock'}
                  </p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Source: {data.resolved.ai?.source ?? 'default'} · Mode: {data.data_mode}
                  </p>
                </div>

                <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    T-021 Scribe Live Gate
                  </span>
                  <p
                    className={cn(
                      'font-title text-title-md mt-gutter-xs',
                      data.real_mode_eligible.checks.scribe_eval_passed ||
                        (aiOps?.summary.passing_runs ?? 0) > 0
                        ? 'text-safety-green'
                        : 'text-safety-amber',
                    )}
                  >
                    {data.real_mode_eligible.checks.scribe_eval_passed ||
                    (aiOps?.summary.passing_runs ?? 0) > 0
                      ? 'Passed (0% Hallucinations)'
                      : 'Awaiting owner_clips eval'}
                  </p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Requires 0% hallucinated doses &amp; ≥ 92% drug F1
                  </p>
                </div>

                <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Eval Runs Summary
                  </span>
                  <p className="font-title text-title-md text-light-on-surface mt-gutter-xs">
                    {aiOps
                      ? `${aiOps.summary.passing_runs} / ${aiOps.summary.total_runs} passing`
                      : aiOpsLoading
                        ? 'Loading…'
                        : '—'}
                  </p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    {aiOps?.summary.best_f1 !== null && aiOps?.summary.best_f1 !== undefined
                      ? `Best F1 ${(aiOps.summary.best_f1 * 100).toFixed(1)}% · ${aiOps.summary.total_hallucinated_rows} halluc.`
                      : 'No eval runs recorded yet'}
                  </p>
                </div>

                <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    COGS Guardrail
                  </span>
                  <p className="font-title text-title-md text-light-on-surface mt-gutter-xs">
                    ≤ ₹1,000 / clinic / mo
                  </p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    {aiOps
                      ? `${aiOps.summary.scribe_live_clinics} clinics live · Mumbai residency`
                      : 'Zero credit card stack · Mumbai residency'}
                  </p>
                </div>
              </div>

              <div
                data-testid="ai-ops-runs"
                className="bg-light-surface border border-light-outline-variant rounded-xl overflow-hidden shadow-card"
              >
                <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant flex items-center justify-between gap-gutter-sm">
                  <div>
                    <h2 className="font-title text-title-md text-light-on-surface">
                      Scribe Eval Gate Runs
                    </h2>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Metrics only — zero transcripts, audio, PII, or secrets are stored or
                      returned.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={aiOpsLoading}
                    onClick={() => void loadAiOps()}
                    className="min-h-[36px] px-gutter-md rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container-low disabled:opacity-50"
                  >
                    {aiOpsLoading ? 'Refreshing…' : 'Refresh'}
                  </button>
                </div>

                {aiOpsError && !aiOps ? (
                  <p className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
                    Eval run history unavailable ({aiOpsError}).
                  </p>
                ) : !aiOps || aiOps.runs.length === 0 ? (
                  <p className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
                    No scribe eval runs recorded yet. Runs are imported strictly from{' '}
                    <code className="font-mono text-mono-sm">pnpm evals --json</code> via{' '}
                    <code className="font-mono text-mono-sm">pnpm record-eval</code>.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface-variant">
                          <th className="py-gutter-sm px-gutter-lg">Clinic &amp; Dataset</th>
                          <th className="py-gutter-sm px-gutter-md">Provider / Mode</th>
                          <th className="py-gutter-sm px-gutter-md text-right">Cases</th>
                          <th className="py-gutter-sm px-gutter-md text-right">Drug F1</th>
                          <th className="py-gutter-sm px-gutter-md text-right">Halluc.</th>
                          <th className="py-gutter-sm px-gutter-md">Gate</th>
                          <th className="py-gutter-sm px-gutter-lg text-right">Recorded</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-light-outline-variant font-body text-body-sm tabular-nums">
                        {aiOps.runs.map((run) => (
                          <tr key={run.id}>
                            <td className="py-gutter-sm px-gutter-lg">
                              <p className="font-label text-label-sm text-light-on-surface">
                                {run.clinic_name}
                              </p>
                              <p className="font-mono text-mono-sm text-light-on-surface-variant">
                                {run.dataset} · {run.pipeline_version}
                              </p>
                            </td>
                            <td className="py-gutter-sm px-gutter-md font-mono text-mono-sm text-light-on-surface-variant">
                              {run.provider} · {run.ai_mode}
                            </td>
                            <td className="py-gutter-sm px-gutter-md text-right">{run.cases}</td>
                            <td className="py-gutter-sm px-gutter-md text-right font-mono text-mono-sm">
                              {(run.f1 * 100).toFixed(1)}%
                            </td>
                            <td
                              className={cn(
                                'py-gutter-sm px-gutter-md text-right font-mono text-mono-sm',
                                run.hallucinated_rows === 0
                                  ? 'text-safety-green'
                                  : 'text-safety-red',
                              )}
                            >
                              {run.hallucinated_rows}
                            </td>
                            <td className="py-gutter-sm px-gutter-md">
                              <span
                                className={cn(
                                  'px-gutter-sm py-0.5 rounded-full font-label text-label-sm',
                                  run.passes_gate
                                    ? 'bg-safety-green-bg text-on-safety-green-bg'
                                    : 'bg-safety-amber-bg text-on-safety-amber-bg',
                                )}
                              >
                                {run.passes_gate ? 'Pass' : 'Blocked'}
                              </span>
                            </td>
                            <td className="py-gutter-sm px-gutter-lg text-right text-light-on-surface-variant">
                              {new Date(run.recorded_at).toLocaleDateString()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          )}

          {tab === 'drug' && (
            <section className="flex flex-col gap-gutter-lg">
              {drugs && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-md tabular-nums">
                  <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      Global Brands
                    </span>
                    <p className="font-headline text-headline-md text-light-on-surface mt-gutter-xs">
                      {drugs.stats.total_drugs.toLocaleString('en-IN')}
                    </p>
                  </div>
                  <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      Unique Salts
                    </span>
                    <p className="font-headline text-headline-md text-light-on-surface mt-gutter-xs">
                      {drugs.stats.total_salts.toLocaleString('en-IN')}
                    </p>
                  </div>
                  <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      Scheduled (H / H1 / X)
                    </span>
                    <p className="font-title text-title-md text-light-on-surface mt-gutter-xs font-mono">
                      {drugs.stats.schedule_counts.H} / {drugs.stats.schedule_counts.H1} /{' '}
                      {drugs.stats.schedule_counts.X}
                    </p>
                  </div>
                  <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      Phonetic Aliases
                    </span>
                    <p className="font-headline text-headline-md text-light-on-surface mt-gutter-xs">
                      {drugs.stats.total_aliases.toLocaleString('en-IN')}
                    </p>
                  </div>
                </div>
              )}

              <div
                data-testid="drug-master-panel"
                className="bg-light-surface border border-light-outline-variant rounded-xl overflow-hidden shadow-card"
              >
                <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant flex flex-wrap items-center justify-between gap-gutter-md">
                  <div>
                    <h2 className="font-title text-title-md text-light-on-surface">
                      Indian Drug Master (NRCeS CDCI / SNOMED CT India)
                    </h2>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Deterministic safety rules (`@clinic-os/safety`). Zero 1mg/PharmEasy scraping.
                    </p>
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      setDrugPage(1);
                      void loadDrugs(drugQuery, drugSchedule, 1);
                    }}
                    className="flex flex-wrap items-center gap-gutter-xs"
                  >
                    <div className="relative">
                      <Search
                        className="w-4 h-4 text-light-outline absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                        aria-hidden="true"
                      />
                      <input
                        type="search"
                        aria-label="Search drugs"
                        value={drugQuery}
                        onChange={(e) => setDrugQuery(e.target.value)}
                        placeholder="Brand, salt, or alias…"
                        className="min-h-[36px] pl-8 pr-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface"
                      />
                    </div>
                    <select
                      aria-label="Filter by schedule"
                      value={drugSchedule}
                      onChange={(e) => {
                        const next = e.target.value as AdminDrugScheduleFilter;
                        setDrugSchedule(next);
                        setDrugPage(1);
                        void loadDrugs(drugQuery, next, 1);
                      }}
                      className="min-h-[36px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface"
                    >
                      <option value="all">All Schedules</option>
                      <option value="H">Schedule H</option>
                      <option value="H1">Schedule H1</option>
                      <option value="X">Schedule X</option>
                      <option value="otc">OTC / Unscheduled</option>
                    </select>
                    <button
                      type="submit"
                      disabled={drugsLoading}
                      className="min-h-[36px] px-gutter-md rounded-lg bg-clinical-teal text-light-on-primary font-label text-label-sm hover:bg-clinical-teal-hover disabled:opacity-50"
                    >
                      Search
                    </button>
                  </form>
                </div>

                {drugsError ? (
                  <p className="p-gutter-lg font-body text-body-sm text-safety-red">{drugsError}</p>
                ) : drugsLoading && !drugs ? (
                  <p className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
                    Loading drug master…
                  </p>
                ) : !drugs || drugs.items.length === 0 ? (
                  <p className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
                    No matching drugs found in the global reference catalog.
                  </p>
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface-variant">
                            <th className="py-gutter-sm px-gutter-lg">Brand &amp; Salt</th>
                            <th className="py-gutter-sm px-gutter-md">Strength / Form</th>
                            <th className="py-gutter-sm px-gutter-md">Schedule</th>
                            <th className="py-gutter-sm px-gutter-md">Hinglish Alias Phonetics</th>
                            <th className="py-gutter-sm px-gutter-lg text-right">Source</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-light-outline-variant font-body text-body-sm">
                          {drugs.items.map((drug) => (
                            <tr key={drug.id}>
                              <td className="py-gutter-md px-gutter-lg">
                                <p className="font-label text-label-lg text-light-on-surface">
                                  {drug.brand_name}
                                </p>
                                <p className="text-light-on-surface-variant">{drug.generic_salt}</p>
                              </td>
                              <td className="py-gutter-md px-gutter-md text-light-on-surface-variant">
                                {[drug.strength, drug.dosage_form].filter(Boolean).join(' · ') ||
                                  '—'}
                              </td>
                              <td className="py-gutter-md px-gutter-md">
                                <span
                                  className={cn(
                                    'px-gutter-sm py-0.5 rounded font-mono text-mono-sm',
                                    drug.schedule === 'X'
                                      ? 'bg-safety-red-bg text-on-safety-red-bg'
                                      : drug.schedule === 'H1'
                                        ? 'bg-safety-amber-bg text-on-safety-amber-bg'
                                        : drug.schedule === 'H'
                                          ? 'bg-ai-indigo-soft text-ai-indigo'
                                          : 'bg-light-surface-container text-light-on-surface-variant',
                                  )}
                                >
                                  {drug.schedule ?? 'OTC'}
                                </span>
                              </td>
                              <td className="py-gutter-md px-gutter-md font-mono text-mono-sm text-light-on-surface-variant">
                                {drug.aliases.length > 0 ? drug.aliases.join(', ') : '—'}
                              </td>
                              <td className="py-gutter-md px-gutter-lg text-right font-mono text-mono-sm text-light-on-surface-variant">
                                {drug.source}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="px-gutter-lg py-gutter-sm border-t border-light-outline-variant flex items-center justify-between font-body text-body-sm text-light-on-surface-variant tabular-nums">
                      <span>
                        Page {drugs.page} of {drugs.total_pages} ·{' '}
                        {drugs.total.toLocaleString('en-IN')} matching
                      </span>
                      <div className="flex items-center gap-gutter-xs">
                        <button
                          type="button"
                          disabled={drugsLoading || drugs.page <= 1}
                          onClick={() => {
                            const prevPage = Math.max(1, drugs.page - 1);
                            setDrugPage(prevPage);
                            void loadDrugs(drugQuery, drugSchedule, prevPage);
                          }}
                          className="min-h-[32px] px-gutter-sm rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface disabled:opacity-40"
                        >
                          Previous
                        </button>
                        <button
                          type="button"
                          disabled={drugsLoading || drugs.page >= drugs.total_pages}
                          onClick={() => {
                            const nextPage = Math.min(drugs.total_pages, drugs.page + 1);
                            setDrugPage(nextPage);
                            void loadDrugs(drugQuery, drugSchedule, nextPage);
                          }}
                          className="min-h-[32px] px-gutter-sm rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface disabled:opacity-40"
                        >
                          Next
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </section>
          )}

          {tab === 'health' && (
            <section className="flex flex-col gap-gutter-lg">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md tabular-nums">
                <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Realtime &amp; Outbox
                  </span>
                  <p className="font-title text-title-md text-safety-green mt-gutter-xs">
                    {data.resolved.realtime?.provider_id ?? 'postgres'} · Healthy
                  </p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    {aiOps ? `${aiOps.health.pending_requests} open dock requests` : 'SSE active'}
                  </p>
                </div>
                <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Storage &amp; Residency
                  </span>
                  <p className="font-title text-title-md text-light-on-surface mt-gutter-xs">
                    {data.resolved.storage?.provider_id ?? 'postgres'} · ap-south-1
                  </p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Audio wiped ≤ 5 min post-consult
                  </p>
                </div>
                <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Platform Control &amp; Mode
                  </span>
                  <p className="font-title text-title-md text-light-on-surface mt-gutter-xs">
                    {data.data_mode === 'real' ? 'Real Patient Mode' : 'Synthetic Mode'}
                  </p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    {aiOps
                      ? `${aiOps.health.total_clinics} clinics · ${aiOps.health.audit_events_count} audit events`
                      : `${data.audit.length} recent audit events`}
                  </p>
                </div>
              </div>

              <div className="bg-light-surface border border-light-outline-variant rounded-xl overflow-hidden shadow-card">
                <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant flex items-center justify-between">
                  <h2 className="font-title text-title-md text-light-on-surface">
                    Integrations &amp; Platform Audit Trail
                  </h2>
                  <span className="font-mono text-mono-sm text-light-on-surface-variant">
                    {data.audit.length} recent events
                  </span>
                </div>
                {data.audit.length === 0 ? (
                  <p className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
                    No configuration changes recorded yet.
                  </p>
                ) : (
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface-variant">
                        <th className="py-gutter-sm px-gutter-lg">Action</th>
                        <th className="py-gutter-sm px-gutter-md">Target</th>
                        <th className="py-gutter-sm px-gutter-md">Metadata</th>
                        <th className="py-gutter-sm px-gutter-lg text-right">Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-light-outline-variant font-body text-body-sm tabular-nums">
                      {data.audit.map((ev) => (
                        <tr key={ev.id}>
                          <td className="py-gutter-sm px-gutter-lg font-mono text-mono-sm text-light-on-surface">
                            {ev.action}
                          </td>
                          <td className="py-gutter-sm px-gutter-md font-mono text-mono-sm text-light-on-surface-variant">
                            {ev.target}
                          </td>
                          <td className="py-gutter-sm px-gutter-md font-mono text-mono-sm text-light-on-surface-variant">
                            {JSON.stringify(ev.metadata)}
                          </td>
                          <td className="py-gutter-sm px-gutter-lg text-right text-light-on-surface-variant">
                            {new Date(ev.created_at).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </section>
          )}
        </>
      ) : null}
    </div>
  );
}
