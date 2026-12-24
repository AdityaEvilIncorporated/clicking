import { useEffect, useState } from 'react';
import { ClinicalToast, cn, TableSkeleton } from '@clinic-os/ui';
import { ArrowLeft } from 'lucide-react';
import {
  formatInrPaise,
  getAdminClinic,
  setClinicDockOverride,
  setClinicScribeLive,
  updateClinicSubscription,
  type AdminClinicDetail,
} from '../../lib/admin-api';
import { useAdminLevel } from '../../lib/admin-level';
import { BillingTab, type SubscriptionStatus } from './BillingTab';
import { SafetyTab } from './SafetyTab';
import { SwitchboardTab } from './SwitchboardTab';
import { TeamTab } from './TeamTab';

export interface ClinicDetailPageProps {
  clinicId: string;
  initialDetail?: AdminClinicDetail;
  onNavigate: (path: string) => void;
}

type DetailTab = 'switchboard' | 'billing' | 'team' | 'safety';

export function ClinicDetailPage({ clinicId, initialDetail, onNavigate }: ClinicDetailPageProps) {
  const canChange = useAdminLevel() === 'super_admin';
  const [detail, setDetail] = useState<AdminClinicDetail | null>(initialDetail ?? null);
  const [loading, setLoading] = useState(!initialDetail);
  const [tab, setTab] = useState<DetailTab>('switchboard');
  const [busyDock, setBusyDock] = useState<string | null>(null);
  const [busyScribe, setBusyScribe] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [planId, setPlanId] = useState(initialDetail?.subscription?.plan_id ?? '');
  const [subStatus, setSubStatus] = useState<SubscriptionStatus>(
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

  const currentPlan = detail.plans.find((p) => p.id === detail.subscription?.plan_id);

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

      {!canChange && (
        <p className="font-body text-body-sm text-light-on-surface-variant">
          You can look at this clinic. Only a Super Admin can change it.
        </p>
      )}
      <fieldset disabled={!canChange} className="contents">
        {tab === 'switchboard' && (
          <SwitchboardTab
            detail={detail}
            busyDock={busyDock}
            busyScribe={busyScribe}
            toggleDock={toggleDock}
            toggleScribeLive={toggleScribeLive}
          />
        )}
        {tab === 'billing' && (
          <BillingTab
            detail={detail}
            planId={planId}
            setPlanId={setPlanId}
            subStatus={subStatus}
            setSubStatus={setSubStatus}
            saveSubscription={saveSubscription}
          />
        )}
        {tab === 'team' && <TeamTab detail={detail} />}
        {tab === 'safety' && <SafetyTab detail={detail} />}
      </fieldset>
    </div>
  );
}
