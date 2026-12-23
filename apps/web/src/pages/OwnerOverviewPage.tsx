import { ClinicalToast, OfflineHairlineBar, TableSkeleton } from '@clinic-os/ui';
import { BarChart3, Puzzle, Settings, Stethoscope } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { fetchMe } from '../lib/auth-client';
import {
  fetchOwnerOverview,
  formatInrFromPaise,
  initialsFromName,
  updateOwnerDigest,
  type OwnerOverviewDto,
} from '../lib/owner-api';

export interface OwnerOverviewPageProps {
  onNavigate?: (path: string) => void;
  /** Optional preloaded state for isolated SSR / unit tests. */
  initialState?: OwnerOverviewDto;
}

export function OwnerOverviewPage({ onNavigate, initialState }: OwnerOverviewPageProps) {
  const [data, setData] = useState<OwnerOverviewDto | null>(initialState ?? null);
  const [loading, setLoading] = useState(!initialState);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savingDigest, setSavingDigest] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [userInitials, setUserInitials] = useState(
    initialsFromName(initialState?.clinic?.name ?? 'Clinic OS'),
  );
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  };

  const go = (path: string) => {
    if (onNavigate) {
      onNavigate(path);
      return;
    }
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  };

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (initialState) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const [overviewData, me] = await Promise.all([
          fetchOwnerOverview(),
          fetchMe().catch(() => null),
        ]);
        if (cancelled) return;
        setData(overviewData);
        if (me?.user.full_name) {
          setUserInitials(initialsFromName(me.user.full_name));
        } else if (overviewData.clinic?.name) {
          setUserInitials(initialsFromName(overviewData.clinic.name));
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load clinic overview');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialState]);

  const clinicName = data?.clinic?.name ?? 'Clinic OS';
  const clinicPlace = [data?.clinic?.name, data?.clinic?.city].filter(Boolean).join(' · ');
  const canEditDigest = (data?.role ?? 'owner') === 'owner';

  const dailyVolume = useMemo(() => data?.daily_volume ?? [], [data?.daily_volume]);
  const maxDailyCount = useMemo(
    () => Math.max(1, ...dailyVolume.map((d) => d.count)),
    [dailyVolume],
  );
  const avgPerDay = useMemo(() => {
    if (dailyVolume.length === 0) return 0;
    const sum = dailyVolume.reduce((acc, d) => acc + d.count, 0);
    return Math.round(sum / dailyVolume.length);
  }, [dailyVolume]);

  const handleToggleDigest = async (next: boolean) => {
    if (!canEditDigest || savingDigest) return;
    setSavingDigest(true);
    setErrorMsg(null);
    const prev = data?.digest_enabled ?? false;
    setData((curr) => (curr ? { ...curr, digest_enabled: next } : curr));
    try {
      const saved = await updateOwnerDigest(next);
      setData((curr) => (curr ? { ...curr, digest_enabled: saved } : curr));
      showToast(saved ? '9 PM WhatsApp digest enabled' : '9 PM WhatsApp digest paused');
    } catch (err) {
      setData((curr) => (curr ? { ...curr, digest_enabled: prev } : curr));
      setErrorMsg(err instanceof Error ? err.message : 'Could not update digest setting');
    } finally {
      setSavingDigest(false);
    }
  };

  const delta = data?.patients_seen_delta_pct ?? null;
  const deltaLabel =
    delta === null
      ? 'Last 7 days'
      : delta >= 0
        ? `+${delta}% vs last week`
        : `${delta}% vs last week`;

  return (
    <div className="min-h-screen bg-light-background text-light-on-background font-body flex flex-col">
      <OfflineHairlineBar offline={isOffline} />

      {/* Whisper-Quiet 52px Top Bar (Stitch a9) */}
      <header className="h-[52px] bg-light-surface border-b border-light-outline-variant px-gutter-xl flex items-center justify-between sticky top-0 z-30">
        <div className="flex items-center gap-gutter-sm min-w-0">
          <div className="w-7 h-7 rounded bg-light-primary text-light-on-primary flex items-center justify-center font-headline text-label-lg shrink-0">
            C
          </div>
          <span className="font-title text-title-md text-light-on-surface truncate">
            {`${clinicName} · Owner Overview`}
          </span>
        </div>
        <div className="flex items-center gap-gutter-md shrink-0">
          <span className="hidden sm:inline-flex items-center min-h-[36px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface">
            {clinicName}
          </span>
          <div
            aria-label="Member avatar"
            className="w-8 h-8 rounded-full bg-light-primary-container text-light-on-primary-container flex items-center justify-center font-label text-label-sm"
          >
            {userInitials}
          </div>
        </div>
      </header>

      <div className="flex-1 flex min-h-0">
        {/* 64px Owner Rail (Stitch a9) */}
        <nav
          aria-label="Owner navigation"
          className="w-16 bg-light-surface border-r border-light-outline-variant flex flex-col items-center py-gutter-lg gap-gutter-md shrink-0"
        >
          <a
            href="/overview"
            title="Overview"
            aria-label="Overview"
            aria-current="page"
            onClick={(e) => {
              e.preventDefault();
              go('/overview');
            }}
            className="w-11 h-11 rounded flex items-center justify-center bg-light-primary-container text-light-on-primary-container transition-colors duration-state-change"
          >
            <BarChart3 className="w-[22px] h-[22px]" aria-hidden="true" />
          </a>
          <a
            href="/consult"
            title="Consult"
            aria-label="Consult"
            onClick={(e) => {
              e.preventDefault();
              go('/consult');
            }}
            className="w-11 h-11 rounded flex items-center justify-center text-light-on-surface-variant hover:bg-light-surface-container transition-colors duration-state-change"
          >
            <Stethoscope className="w-[22px] h-[22px]" aria-hidden="true" />
          </a>
          <a
            href="/docks"
            title="Docks & Plan"
            aria-label="Docks & Plan"
            onClick={(e) => {
              e.preventDefault();
              go('/docks');
            }}
            className="w-11 h-11 rounded flex items-center justify-center text-light-on-surface-variant hover:bg-light-surface-container transition-colors duration-state-change"
          >
            <Puzzle className="w-[22px] h-[22px]" aria-hidden="true" />
          </a>
          <a
            href="/settings"
            title="Settings"
            aria-label="Settings"
            onClick={(e) => {
              e.preventDefault();
              go('/settings');
            }}
            className="mt-auto w-11 h-11 rounded flex items-center justify-center text-light-on-surface-variant hover:bg-light-surface-container transition-colors duration-state-change"
          >
            <Settings className="w-[22px] h-[22px]" aria-hidden="true" />
          </a>
        </nav>

        <main className="flex-1 p-gutter-xl max-w-6xl mx-auto w-full flex flex-col gap-gutter-xl">
          {errorMsg ? (
            <div
              role="alert"
              className="rounded-lg border border-safety-red/30 bg-safety-red-bg text-on-safety-red-bg px-gutter-lg py-gutter-md font-body text-body-sm"
            >
              {errorMsg}
            </div>
          ) : null}

          {loading ? (
            <TableSkeleton rows={5} />
          ) : (
            <>
              {/* Header + 9 PM WhatsApp Digest Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                <div>
                  <h1 className="font-headline text-headline-md text-light-on-surface">
                    Clinic Performance
                  </h1>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Last 7 days{clinicPlace ? ` · ${clinicPlace}` : ''}
                  </p>
                </div>
                <label className="flex items-center gap-gutter-sm px-gutter-md py-gutter-sm bg-light-surface border border-light-outline-variant rounded-lg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(data?.digest_enabled)}
                    disabled={!canEditDigest || savingDigest}
                    onChange={(e) => void handleToggleDigest(e.target.checked)}
                    className="rounded border-light-outline-variant text-light-primary focus:ring-light-primary"
                  />
                  <span className="font-label text-label-sm text-light-on-surface">
                    9 PM WhatsApp Daily Digest
                  </span>
                </label>
              </div>

              {/* Calm 4-KPI Row */}
              <section
                aria-label="Key Performance Indicators"
                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-md tabular-nums"
              >
                <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Patients Seen
                  </span>
                  <span className="font-headline text-headline-lg text-light-on-surface">
                    {new Intl.NumberFormat('en-IN').format(data?.patients_seen ?? 0)}
                  </span>
                  <span
                    className={
                      delta !== null && delta >= 0
                        ? 'font-body text-body-sm text-safety-green'
                        : 'font-body text-body-sm text-light-on-surface-variant'
                    }
                  >
                    {deltaLabel}
                  </span>
                </div>

                <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Total Collections
                  </span>
                  <span className="font-headline text-headline-lg text-light-on-surface">
                    {formatInrFromPaise(data?.total_collections_paise ?? 0)}
                  </span>
                  <span className="font-body text-body-sm text-light-on-surface-variant">
                    {data?.fee_tally_available || (data?.total_collections_paise ?? 0) > 0
                      ? `${data?.upi_pct ?? 0}% UPI · ${data?.cash_pct ?? 0}% Cash`
                      : 'Enable Fee Tally to track'}
                  </span>
                </div>

                <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Avg Wait Time
                  </span>
                  <span className="font-headline text-headline-lg text-light-on-surface">
                    {(data?.avg_wait_minutes ?? 0) > 0 ? `${data?.avg_wait_minutes} min` : '—'}
                  </span>
                  <span className="font-body text-body-sm text-light-on-surface-variant">
                    Check-in to Rx approval
                  </span>
                </div>

                <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Scribe Adoption
                  </span>
                  <span className="font-headline text-headline-lg text-light-on-surface">
                    {`${data?.scribe_adoption_pct ?? 0}%`}
                  </span>
                  <span className="font-body text-body-sm text-light-on-surface-variant">
                    {`${data?.scribe_consults ?? 0} of ${data?.patients_seen ?? 0} consults`}
                  </span>
                </div>
              </section>

              {/* 2 Uncluttered Charts */}
              <section className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl">
                {/* Daily Volume */}
                <div className="lg:col-span-7 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-lg">
                  <div className="flex items-center justify-between">
                    <h2 className="font-title text-title-md text-light-on-surface">
                      Daily Patient Volume
                    </h2>
                    <span className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                      {`Avg ${avgPerDay} / day`}
                    </span>
                  </div>

                  <div className="h-48 flex items-end justify-between gap-gutter-md pt-gutter-md border-b border-light-outline-variant pb-gutter-sm tabular-nums">
                    {dailyVolume.map((day) => {
                      const heightPx =
                        day.count > 0
                          ? Math.max(12, Math.round((day.count / maxDailyCount) * 144))
                          : 4;
                      return (
                        <div
                          key={day.date}
                          className="flex-1 flex flex-col items-center gap-gutter-xs"
                        >
                          <span className="font-mono text-mono-sm text-light-on-surface-variant">
                            {day.count}
                          </span>
                          <div
                            className={
                              day.count > 0
                                ? 'w-full max-w-[36px] bg-light-primary rounded-t transition-all duration-state-change'
                                : 'w-full max-w-[36px] bg-light-surface-container-high rounded-t'
                            }
                            style={{ height: `${heightPx}px` }}
                          />
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex justify-between text-center font-label text-label-sm text-light-on-surface-variant">
                    {dailyVolume.map((day) => (
                      <span key={day.date} className="flex-1">
                        {day.day_label}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Top Diagnoses */}
                <div className="lg:col-span-5 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-md">
                  <h2 className="font-title text-title-md text-light-on-surface">Top Diagnoses</h2>
                  {(data?.top_diagnoses ?? []).length === 0 ? (
                    <p className="font-body text-body-sm text-light-on-surface-variant py-gutter-lg">
                      No approved diagnoses recorded in the last 7 days.
                    </p>
                  ) : (
                    <div className="flex flex-col gap-gutter-md tabular-nums">
                      {data?.top_diagnoses.map((diag, idx) => {
                        const barOpacity =
                          idx === 0
                            ? 'bg-light-primary'
                            : idx === 1
                              ? 'bg-light-primary/80'
                              : idx === 2
                                ? 'bg-light-primary/65'
                                : 'bg-light-primary/50';
                        return (
                          <div key={diag.text} className="flex flex-col gap-gutter-xs">
                            <div className="flex justify-between font-body text-body-sm gap-gutter-sm">
                              <span className="text-light-on-surface truncate">{diag.text}</span>
                              <span className="text-light-on-surface-variant shrink-0">
                                {diag.count} ({diag.pct}%)
                              </span>
                            </div>
                            <div className="h-2 rounded-full bg-light-surface-container overflow-hidden">
                              <div
                                className={`h-full ${barOpacity} rounded-full`}
                                style={{ width: `${Math.min(100, Math.max(4, diag.pct))}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>
            </>
          )}
        </main>
      </div>

      <ClinicalToast
        visible={toastMsg !== null}
        message={toastMsg ?? ''}
        onDismiss={() => setToastMsg(null)}
      />
    </div>
  );
}
