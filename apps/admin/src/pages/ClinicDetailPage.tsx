import { useEffect, useState } from 'react';
import {
  ClinicalToast,
  DockToggleSwitch,
  LiveSidebarPreview,
  TableSkeleton,
  cn,
  type SidebarPreviewItem,
} from '@clinic-os/ui';
import { ArrowLeft, ShieldAlert, Sparkles } from 'lucide-react';
import {
  formatInrPaise,
  getAdminClinic,
  setClinicDockOverride,
  setClinicScribeLive,
  updateClinicSubscription,
  type AdminClinicDetail,
} from '../lib/admin-api';

export interface ClinicDetailPageProps {
  clinicId: string;
  initialDetail?: AdminClinicDetail;
  onNavigate: (path: string) => void;
}

type DetailTab = 'switchboard' | 'billing' | 'team' | 'safety';

const SIDEBAR_LABELS: Record<string, string> = {
  'ambient-scribe': 'Consult (Scribe)',
  'reception-queue': 'Front Desk',
  'templates-formulary': 'Templates',
  'fee-tally': 'Billing',
  billing: 'Billing Pro',
  appointments: 'Appointments',
  'mini-pharmacy': 'Mini Pharmacy',
  'lab-lite': 'Lab Lite',
  analytics: 'Overview',
  'hello-dock': 'Hello dock',
};

export function ClinicDetailPage({ clinicId, initialDetail, onNavigate }: ClinicDetailPageProps) {
  const [detail, setDetail] = useState<AdminClinicDetail | null>(initialDetail ?? null);
  const [loading, setLoading] = useState(!initialDetail);
  const [tab, setTab] = useState<DetailTab>('switchboard');
  const [busyDock, setBusyDock] = useState<string | null>(null);
  const [busyScribe, setBusyScribe] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [planId, setPlanId] = useState(initialDetail?.subscription?.plan_id ?? '');
  const [subStatus, setSubStatus] = useState<'trialing' | 'active' | 'past_due' | 'cancelled'>(
    initialDetail?.subscription?.status ?? 'active',
  );

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const res = await getAdminClinic(clinicId);
      setDetail(res);
      setPlanId(res.subscription?.plan_id ?? res.plans[0]?.id ?? '');
      setSubStatus(res.subscription?.status ?? 'active');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load clinic');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!initialDetail) void refresh();
  }, [clinicId, initialDetail]);

  async function toggleDock(dockId: string, enabled: boolean) {
    if (!detail) return;
    setBusyDock(dockId);
    setError(null);
    // Optimistic update for <1s perceived switchboard latency.
    const previous = detail;
    setDetail({
      ...detail,
      docks: detail.docks.map((d) => (d.id === dockId ? { ...d, enabled, source: 'override' } : d)),
    });
    try {
      const res = await setClinicDockOverride(clinicId, dockId, {
        enabled,
        source: 'override',
      });
      const enabledSet = new Set(res.enabled_docks);
      setDetail((curr) =>
        curr
          ? {
              ...curr,
              docks: curr.docks.map((d) => ({
                ...d,
                enabled: enabledSet.has(d.id),
                source: d.id === dockId ? 'override' : d.source,
              })),
            }
          : curr,
      );
      setToast(`${dockId} ${enabled ? 'enabled' : 'disabled'} live via SSE`);
    } catch (err) {
      setDetail(previous);
      setError(err instanceof Error ? err.message : 'Failed to update dock');
    } finally {
      setBusyDock(null);
    }
  }

  async function toggleScribeLive(nextLive: boolean) {
    if (!detail) return;
    setBusyScribe(true);
    setError(null);
    try {
      const res = await setClinicScribeLive(clinicId, nextLive);
      setDetail({
        ...detail,
        scribe: {
          ...detail.scribe,
          live: res.scribe.live,
          eval_run_id: res.scribe.eval_run_id,
        },
      });
      setToast(nextLive ? 'Ambient scribe set LIVE' : 'Ambient scribe switched OFF');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to change scribe state');
    } finally {
      setBusyScribe(false);
    }
  }

  async function saveSubscription() {
    if (!planId) return;
    setError(null);
    try {
      await updateClinicSubscription(clinicId, { plan_id: planId, status: subStatus });
      await refresh();
      setToast('Subscription updated');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update subscription');
    }
  }

  if (loading && !detail) {
    return (
      <div className="flex-1 p-gutter-xl max-w-6xl mx-auto w-full flex flex-col gap-gutter-lg">
        <TableSkeleton rows={6} />
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="flex-1 p-gutter-xl max-w-6xl mx-auto w-full">
        <p className="font-body text-body-md text-light-on-surface-variant">
          {error ?? 'Clinic not found.'}
        </p>
      </div>
    );
  }

  const latestEval = detail.scribe.latest_eval;
  const gatePassed = Boolean(latestEval?.passes_gate);
  const canTurnOnScribe = gatePassed || detail.scribe.live;

  const currentPlan = detail.plans.find((p) => p.id === detail.subscription?.plan_id);
  const previewItems: SidebarPreviewItem[] = [
    ...detail.docks
      .filter((d) => SIDEBAR_LABELS[d.id] || d.enabled)
      .slice(0, 10)
      .map((d) => ({
        id: d.id,
        label: SIDEBAR_LABELS[d.id] ?? d.name,
        enabled: d.enabled,
        active: d.id === 'ambient-scribe',
      })),
    { id: 'patients', label: 'Patients', enabled: true, core: true },
    { id: 'settings', label: 'Settings', enabled: true, core: true },
  ];

  return (
    <div className="flex-1 p-gutter-xl max-w-6xl mx-auto w-full flex flex-col gap-gutter-lg">
      <ClinicalToast
        visible={Boolean(toast)}
        message={toast ?? ''}
        position="fixed"
        onDismiss={() => setToast(null)}
      />

      <header className="flex flex-wrap items-center justify-between gap-gutter-md">
        <div>
          <button
            type="button"
            onClick={() => onNavigate('/clinics')}
            className="inline-flex items-center gap-1 font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface mb-gutter-xs"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>All Clinics</span>
          </button>
          <div className="flex items-center gap-gutter-sm">
            <h1 className="font-headline text-headline-lg text-light-on-surface">
              {detail.clinic.name}
            </h1>
            <span className="px-gutter-sm py-0.5 rounded-full bg-safety-green-bg text-on-safety-green-bg font-label text-label-sm">
              {detail.subscription?.status ?? 'active'}
            </span>
          </div>
          <p className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
            {detail.clinic.city ?? 'India'} · {currentPlan?.name ?? 'Custom'} (
            {formatInrPaise(currentPlan?.monthly_price_paise ?? 0)}/mo) · {detail.members.length}{' '}
            staff · {detail.clinic.data_region}
          </p>
        </div>

        <span className="px-gutter-md py-gutter-xs rounded-full bg-light-primary-container text-light-on-primary-container font-mono text-mono-sm">
          SSE Live Sync (&lt;1s)
        </span>
      </header>

      {error && (
        <div
          role="alert"
          className="px-gutter-md py-gutter-sm rounded-lg bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm"
        >
          {error}
        </div>
      )}

      <div className="border-b border-light-outline-variant flex items-center gap-gutter-lg">
        {(
          [
            { key: 'switchboard', label: 'Dock Switchboard' },
            { key: 'billing', label: 'Personalized Plan & Billing' },
            { key: 'team', label: 'Team & Usage' },
            { key: 'safety', label: 'Requests & Safety' },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={cn(
              'pb-gutter-sm border-b-2 font-label text-label-lg transition-colors duration-state-change',
              tab === t.key
                ? 'border-clinical-teal text-clinical-teal'
                : 'border-transparent text-light-on-surface-variant hover:text-light-on-surface',
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'switchboard' && (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-start">
          <div className="lg:col-span-8 flex flex-col gap-gutter-md">
            {/* Ambient Scribe T-021 Eval Gate Card */}
            <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg flex flex-col gap-gutter-sm shadow-card">
              <div className="flex items-center justify-between gap-gutter-md">
                <div className="flex items-center gap-gutter-sm">
                  <div className="w-8 h-8 rounded-lg bg-ai-indigo-soft text-ai-indigo flex items-center justify-center">
                    <Sparkles className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <div>
                    <p className="font-title text-title-md text-light-on-surface">
                      Ambient Scribe Live Gate (T-021)
                    </p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      {latestEval
                        ? `Latest: ${latestEval.dataset} · ${latestEval.provider} (${latestEval.ai_mode}) · F1 ${(latestEval.f1 * 100).toFixed(1)}% · ${latestEval.hallucinated_rows} hallucinated`
                        : 'No eval run recorded for this clinic yet'}
                    </p>
                  </div>
                </div>
                <span
                  className={cn(
                    'px-gutter-sm py-0.5 rounded-full font-label text-label-sm shrink-0',
                    gatePassed
                      ? 'bg-safety-green-bg text-on-safety-green-bg'
                      : 'bg-safety-amber-bg text-on-safety-amber-bg',
                  )}
                >
                  {gatePassed ? 'Gate Passed' : 'Gate Blocked'}
                </span>
              </div>

              <DockToggleSwitch
                id="scribe-live-switch"
                label="Ambient Scribe Live"
                description={
                  gatePassed
                    ? '0% hallucinated doses and >= 92% drug F1 verified on owner clips.'
                    : 'Stays disabled until T-021 eval gate passes on owner clips (India Vertex/Bedrock).'
                }
                checked={detail.scribe.live}
                disabled={busyScribe || !canTurnOnScribe}
                onChange={(next) => void toggleScribeLive(next)}
              />
            </div>

            {/* Dock Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md tabular-nums">
              {detail.docks.map((d) => {
                const pct =
                  d.meter_limit && d.meter_limit > 0
                    ? Math.min(100, Math.round((d.meter_used / d.meter_limit) * 100))
                    : 0;
                return (
                  <div
                    key={d.id}
                    data-dock-card={d.id}
                    className={cn(
                      'border border-light-outline-variant rounded-xl p-gutter-md flex flex-col gap-gutter-sm shadow-card',
                      d.enabled ? 'bg-light-surface' : 'bg-light-surface-container-low',
                    )}
                  >
                    <DockToggleSwitch
                      id={`dock-switch-${d.id}`}
                      label={d.name}
                      description={`${d.source === 'off' ? 'OFF' : d.source} · ${d.tier}`}
                      checked={d.enabled}
                      tone={d.source === 'trial' ? 'trial' : 'active'}
                      disabled={busyDock === d.id}
                      onChange={(next) => void toggleDock(d.id, next)}
                    />
                    <div className="flex items-center justify-between text-light-on-surface-variant font-mono text-mono-sm">
                      <span>
                        {d.meter_limit !== null
                          ? `${d.meter_used} / ${d.meter_limit}`
                          : `${d.meter_used} / ∞`}
                      </span>
                      <span>{d.id}</span>
                    </div>
                    {d.meter_limit !== null && (
                      <div className="h-1.5 rounded-full bg-light-surface-container overflow-hidden">
                        <div
                          className="h-full bg-clinical-teal rounded-full"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-4 sticky top-6">
            <LiveSidebarPreview items={previewItems} />
          </div>
        </section>
      )}

      {tab === 'billing' && (
        <section className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl grid grid-cols-1 md:grid-cols-2 gap-gutter-lg tabular-nums shadow-card">
          <label className="flex flex-col gap-gutter-xs">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Base Plan
            </span>
            <select
              value={planId}
              onChange={(e) => setPlanId(e.target.value)}
              className="min-h-[44px] px-gutter-sm rounded-lg border border-light-outline-variant font-body text-body-md"
            >
              {detail.plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({formatInrPaise(p.monthly_price_paise)}/mo)
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-gutter-xs">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Subscription Status
            </span>
            <select
              value={subStatus}
              onChange={(e) =>
                setSubStatus(e.target.value as 'trialing' | 'active' | 'past_due' | 'cancelled')
              }
              className="min-h-[44px] px-gutter-sm rounded-lg border border-light-outline-variant font-body text-body-md"
            >
              <option value="active">Active</option>
              <option value="trialing">Trialing</option>
              <option value="past_due">Past Due</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </label>

          <div className="md:col-span-2 flex justify-end">
            <button
              type="button"
              onClick={() => void saveSubscription()}
              className="min-h-[40px] px-gutter-lg rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm"
            >
              Save Plan &amp; Sync
            </button>
          </div>
        </section>
      )}

      {tab === 'team' && (
        <section className="bg-light-surface border border-light-outline-variant rounded-xl overflow-hidden shadow-card">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-light-outline-variant bg-light-surface-container-low">
                <th className="py-gutter-md px-gutter-lg font-label text-label-sm text-light-on-surface-variant">
                  Staff Member
                </th>
                <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                  Role
                </th>
                <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                  Status
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-light-outline-variant">
              {detail.members.map((m) => (
                <tr key={m.id}>
                  <td className="py-gutter-md px-gutter-lg">
                    <p className="font-label text-label-lg text-light-on-surface">{m.full_name}</p>
                    <p className="font-mono text-mono-sm text-light-on-surface-variant">
                      {m.email}
                    </p>
                  </td>
                  <td className="py-gutter-md px-gutter-md font-body text-body-sm text-light-on-surface">
                    {m.role}
                  </td>
                  <td className="py-gutter-md px-gutter-md">
                    <span className="px-gutter-sm py-0.5 rounded-full bg-safety-green-bg text-on-safety-green-bg font-label text-label-sm">
                      {m.active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                </tr>
              ))}
              {detail.members.length === 0 && (
                <tr>
                  <td
                    colSpan={3}
                    className="py-gutter-xl text-center font-body text-body-sm text-light-on-surface-variant"
                  >
                    No members linked yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      )}

      {tab === 'safety' && (
        <section className="flex flex-col gap-gutter-md">
          <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg flex flex-col gap-gutter-md shadow-card">
            <div className="flex items-center gap-gutter-xs">
              <ShieldAlert className="w-4 h-4 text-clinical-teal" aria-hidden="true" />
              <h2 className="font-title text-title-md text-light-on-surface">
                Scribe Evaluation Runs
              </h2>
            </div>
            {detail.scribe.recent_evals.length === 0 ? (
              <p className="font-body text-body-sm text-light-on-surface-variant">
                No eval runs recorded for this clinic yet.
              </p>
            ) : (
              <div className="divide-y divide-light-outline-variant tabular-nums">
                {detail.scribe.recent_evals.map((ev) => (
                  <div
                    key={ev.id}
                    className="py-gutter-sm flex flex-wrap items-center justify-between gap-gutter-sm"
                  >
                    <div>
                      <p className="font-label text-label-sm text-light-on-surface">
                        {ev.dataset} · {ev.provider} ({ev.ai_mode})
                      </p>
                      <p className="font-mono text-mono-sm text-light-on-surface-variant">
                        {ev.cases} cases · F1 {(ev.f1 * 100).toFixed(2)}% · {ev.hallucinated_rows}{' '}
                        hallucinated
                      </p>
                    </div>
                    <span
                      className={cn(
                        'px-gutter-sm py-0.5 rounded-full font-label text-label-sm',
                        ev.passes_gate
                          ? 'bg-safety-green-bg text-on-safety-green-bg'
                          : 'bg-safety-red-bg text-on-safety-red-bg',
                      )}
                    >
                      {ev.passes_gate ? 'PASS' : 'FAIL'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
