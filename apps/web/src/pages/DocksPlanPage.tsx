import { ClinicalToast, OfflineHairlineBar, TableSkeleton, cn } from '@clinic-os/ui';
import { BarChart3, Lock, Puzzle, Settings, Stethoscope, X } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { fetchMe } from '../lib/auth-client';
import {
  createOwnerDockRequest,
  fetchOwnerDocksPlan,
  formatPlanPrice,
  formatIstDate,
  initialsFromName,
  type OwnerDockCatalogItemDto,
  type OwnerDocksPlanDto,
} from '../lib/owner-api';

export interface DocksPlanPageProps {
  onNavigate?: (path: string) => void;
  /** Optional preloaded state for isolated SSR / unit tests. */
  initialState?: OwnerDocksPlanDto;
  initialTab?: 'grid' | 'requests';
}

function meterLabel(dockName: string, meterKey: string): string {
  if (dockName === 'Ambient scribe' || dockName === 'Ambient AI Scribe') return 'AI Scribe';
  if (dockName === 'WhatsApp delivery') return 'WhatsApp Rx';
  return `${dockName} (${meterKey})`;
}

export function DocksPlanPage({
  onNavigate,
  initialState,
  initialTab = 'grid',
}: DocksPlanPageProps) {
  const [data, setData] = useState<OwnerDocksPlanDto | null>(initialState ?? null);
  const [loading, setLoading] = useState(!initialState);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [tab, setTab] = useState<'grid' | 'requests'>(initialTab);
  const [userInitials, setUserInitials] = useState(
    initialsFromName(initialState?.clinic?.name ?? 'Clinic OS'),
  );
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );

  // Slide-over request drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerCustomMode, setDrawerCustomMode] = useState(false);
  const [selectedDockId, setSelectedDockId] = useState('');
  const [requestNote, setRequestNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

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
        const [planData, me] = await Promise.all([
          fetchOwnerDocksPlan(),
          fetchMe().catch(() => null),
        ]);
        if (cancelled) return;
        setData(planData);
        if (me?.user.full_name) {
          setUserInitials(initialsFromName(me.user.full_name));
        } else if (planData.clinic?.name) {
          setUserInitials(initialsFromName(planData.clinic.name));
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load docks & plan');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialState]);

  const role = data?.role ?? 'owner';
  const canRequest = role === 'owner' || role === 'doctor';
  const clinicName = data?.clinic?.name ?? 'Clinic OS';
  const plan = data?.subscription?.plan ?? null;
  const planText = plan
    ? `${plan.name} · ${formatPlanPrice(plan)}`
    : role === 'owner'
      ? 'No plan yet'
      : 'Your clinic’s owner can see the plan and price';
  const renewsOn = plan?.renews_on ?? data?.subscription?.ends_at;
  const renewsText = renewsOn
    ? formatIstDate(renewsOn)
    : data?.subscription?.status === 'active'
      ? 'Active'
      : '—';

  const docksList = useMemo(() => data?.docks ?? [], [data?.docks]);
  const requestsList = useMemo(() => data?.requests ?? [], [data?.requests]);
  const metersList = useMemo(() => data?.meters ?? [], [data?.meters]);

  const selectedDock: OwnerDockCatalogItemDto | undefined = docksList.find(
    (d) => d.id === selectedDockId,
  );

  const openDockDrawer = (dockId: string) => {
    setDrawerCustomMode(false);
    setSelectedDockId(dockId);
    setRequestNote('');
    setDrawerError(null);
    setDrawerOpen(true);
  };

  const openCustomDrawer = () => {
    const fallbackDock =
      docksList.find((d) => d.id === 'specialty-packs' && !d.has_open_request) ??
      docksList.find((d) => d.status === 'locked' && !d.has_open_request) ??
      docksList.find((d) => !d.has_open_request) ??
      docksList[0];
    setDrawerCustomMode(true);
    setSelectedDockId(fallbackDock?.id ?? '');
    setRequestNote('');
    setDrawerError(null);
    setDrawerOpen(true);
  };

  const closeDrawer = () => {
    if (submitting) return;
    setDrawerOpen(false);
    setDrawerError(null);
  };

  const handleSubmitRequest = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedDockId) {
      setDrawerError('Select a feature area for your request.');
      return;
    }
    setSubmitting(true);
    setDrawerError(null);
    try {
      const created = await createOwnerDockRequest({
        dock_id: selectedDockId,
        note: requestNote.trim() ? requestNote.trim() : null,
      });
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          requests: [created, ...prev.requests],
          docks: prev.docks.map((d) =>
            d.id === selectedDockId ? { ...d, has_open_request: true } : d,
          ),
        };
      });
      setDrawerOpen(false);
      setRequestNote('');
      showToast('Feature request sent');
    } catch (err) {
      setDrawerError(err instanceof Error ? err.message : 'Could not send request');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-light-background text-light-on-background font-body flex flex-col">
      <OfflineHairlineBar offline={isOffline} />

      {/* 52px Top Bar (Stitch a10) */}
      <header className="h-[52px] bg-light-surface border-b border-light-outline-variant px-gutter-xl flex items-center justify-between sticky top-0 z-30">
        <div className="flex items-center gap-gutter-sm min-w-0">
          <div className="w-7 h-7 rounded bg-light-primary text-light-on-primary flex items-center justify-center font-headline text-label-lg shrink-0">
            C
          </div>
          <span className="font-title text-title-md text-light-on-surface truncate">
            {`${clinicName} · Docks & Plan`}
          </span>
        </div>
        <div
          aria-label="Member avatar"
          className="w-8 h-8 rounded-full bg-light-primary-container text-light-on-primary-container flex items-center justify-center font-label text-label-sm shrink-0"
        >
          {userInitials}
        </div>
      </header>

      <div className="flex-1 flex min-h-0">
        {/* 64px Owner Rail (Stitch a10) */}
        <nav
          aria-label="Owner navigation"
          className="w-16 bg-light-surface border-r border-light-outline-variant flex flex-col items-center py-gutter-lg gap-gutter-md shrink-0"
        >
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
            href="/overview"
            title="Overview"
            aria-label="Overview"
            onClick={(e) => {
              e.preventDefault();
              go('/overview');
            }}
            className="w-11 h-11 rounded flex items-center justify-center text-light-on-surface-variant hover:bg-light-surface-container transition-colors duration-state-change"
          >
            <BarChart3 className="w-[22px] h-[22px]" aria-hidden="true" />
          </a>
          <a
            href="/docks"
            title="Docks & Plan"
            aria-label="Docks & Plan"
            aria-current="page"
            onClick={(e) => {
              e.preventDefault();
              go('/docks');
            }}
            className="w-11 h-11 rounded flex items-center justify-center bg-light-primary-container text-light-on-primary-container transition-colors duration-state-change"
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
            <div className="flex flex-col gap-gutter-lg">
              <TableSkeleton rows={5} />
            </div>
          ) : (
            <>
              {/* Slim Plan & Usage Meter Strip */}
              <section
                aria-label="Current Plan and Usage"
                className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-wrap items-center justify-between gap-gutter-lg tabular-nums"
              >
                <div className="flex items-center gap-gutter-xl flex-wrap">
                  <div>
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      Current Plan
                    </span>
                    <p className="font-title text-title-md text-light-on-surface">{planText}</p>
                  </div>
                  <div className="h-8 w-px bg-light-outline-variant hidden sm:block" />
                  <div>
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      Renews
                    </span>
                    <p className="font-body text-body-md text-light-on-surface">{renewsText}</p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-gutter-xl">
                  {metersList.length === 0 ? (
                    <span className="font-body text-body-sm text-light-on-surface-variant">
                      No metered caps on current plan
                    </span>
                  ) : (
                    metersList.map((m) => {
                      const pct =
                        m.limit && m.limit > 0
                          ? Math.min(100, Math.round((m.used / m.limit) * 100))
                          : 0;
                      const isWarn = m.limit !== null && m.limit > 0 && pct >= 80 && pct < 100;
                      const isOver = m.limit !== null && m.limit > 0 && pct >= 100;
                      return (
                        <div
                          key={`${m.dock_id}:${m.meter_key}`}
                          className="flex flex-col gap-gutter-xs w-44"
                        >
                          <div className="flex justify-between font-label text-label-sm">
                            <span className="text-light-on-surface-variant truncate">
                              {meterLabel(m.dock_name, m.meter_key)}
                            </span>
                            <span
                              className={cn(
                                isOver
                                  ? 'text-safety-red'
                                  : isWarn
                                    ? 'text-safety-amber'
                                    : 'text-light-on-surface',
                              )}
                            >
                              {`${new Intl.NumberFormat('en-IN').format(m.used)} / ${
                                m.limit === null
                                  ? '∞'
                                  : new Intl.NumberFormat('en-IN').format(m.limit)
                              }`}
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-light-surface-container overflow-hidden">
                            <div
                              className={cn(
                                'h-full rounded-full transition-all duration-state-change',
                                isOver
                                  ? 'bg-safety-red'
                                  : isWarn
                                    ? 'bg-safety-amber'
                                    : 'bg-light-primary',
                              )}
                              style={{ width: `${m.limit === null ? 24 : pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              {/* Tabs + Custom Request Link */}
              <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                <div
                  role="tablist"
                  aria-label="Docks and Requests"
                  className="inline-flex items-center rounded bg-light-surface border border-light-outline-variant p-gutter-xs"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'grid'}
                    onClick={() => setTab('grid')}
                    className={cn(
                      'px-gutter-md py-gutter-xs rounded-sm font-label text-label-sm transition-colors duration-state-change',
                      tab === 'grid'
                        ? 'bg-light-primary-container text-light-on-primary-container'
                        : 'text-light-on-surface-variant hover:text-light-on-surface',
                    )}
                  >
                    {`Feature Docks (${docksList.length})`}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'requests'}
                    onClick={() => setTab('requests')}
                    className={cn(
                      'px-gutter-md py-gutter-xs rounded-sm font-label text-label-sm transition-colors duration-state-change',
                      tab === 'requests'
                        ? 'bg-light-primary-container text-light-on-primary-container'
                        : 'text-light-on-surface-variant hover:text-light-on-surface',
                    )}
                  >
                    {`My Requests (${requestsList.length})`}
                  </button>
                </div>

                {canRequest ? (
                  <button
                    type="button"
                    onClick={openCustomDrawer}
                    className="font-label text-label-sm text-light-primary hover:underline"
                  >
                    Request something custom
                  </button>
                ) : null}
              </div>

              {/* 3-Column Feature Dock Grid */}
              {tab === 'grid' ? (
                <section
                  id="dock-grid"
                  aria-label="Feature Docks Catalog"
                  className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-gutter-md"
                >
                  {docksList.map((dock) => {
                    if (dock.status === 'active') {
                      return (
                        <div
                          key={dock.id}
                          data-dock-card={dock.id}
                          data-dock-status="active"
                          className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col justify-between gap-gutter-md"
                        >
                          <div className="flex flex-col gap-gutter-xs">
                            <div className="flex items-center justify-between gap-gutter-sm">
                              <h2 className="font-title text-title-md text-light-on-surface">
                                {dock.name}
                              </h2>
                              <span className="inline-flex items-center gap-gutter-xs font-label text-label-sm text-safety-green shrink-0">
                                <span className="w-2 h-2 rounded-full bg-safety-green" />
                                Active
                              </span>
                            </div>
                            <p className="font-body text-body-sm text-light-on-surface-variant">
                              {dock.description}
                            </p>
                          </div>
                          <span className="font-mono text-mono-sm text-light-on-surface-variant">
                            {dock.source === 'override'
                              ? 'Enabled for clinic'
                              : `Included in ${plan?.name ?? 'your plan'}`}
                          </span>
                        </div>
                      );
                    }

                    if (dock.status === 'trial') {
                      const days = dock.trial_days_left ?? 7;
                      return (
                        <div
                          key={dock.id}
                          data-dock-card={dock.id}
                          data-dock-status="trial"
                          className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col justify-between gap-gutter-md"
                        >
                          <div className="flex flex-col gap-gutter-xs">
                            <div className="flex items-center justify-between gap-gutter-sm">
                              <h2 className="font-title text-title-md text-light-on-surface">
                                {dock.name}
                              </h2>
                              <span className="inline-flex items-center gap-gutter-xs font-label text-label-sm text-safety-amber shrink-0">
                                <span className="w-2 h-2 rounded-full bg-safety-amber" />
                                {`${days}d Trial`}
                              </span>
                            </div>
                            <p className="font-body text-body-sm text-light-on-surface-variant">
                              {dock.description}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={!canRequest || dock.has_open_request}
                            onClick={() => openDockDrawer(dock.id)}
                            className={cn(
                              'min-h-[44px] w-full rounded border border-light-outline-variant font-label text-label-sm transition-colors duration-state-change',
                              !canRequest || dock.has_open_request
                                ? 'bg-light-surface-container text-light-on-surface-variant cursor-not-allowed'
                                : 'text-light-on-surface hover:bg-light-surface-container',
                            )}
                          >
                            {dock.has_open_request ? 'Request Sent' : 'Request Permanent Access'}
                          </button>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={dock.id}
                        data-dock-card={dock.id}
                        data-dock-status="locked"
                        className="bg-light-surface-container-low border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col justify-between gap-gutter-md"
                      >
                        <div className="flex flex-col gap-gutter-xs">
                          <div className="flex items-center justify-between gap-gutter-sm">
                            <h2 className="font-title text-title-md text-light-on-surface">
                              {dock.name}
                            </h2>
                            <Lock
                              className="w-[18px] h-[18px] text-light-on-surface-variant shrink-0"
                              aria-hidden="true"
                            />
                          </div>
                          <p className="font-body text-body-sm text-light-on-surface-variant">
                            {dock.description}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={!canRequest || dock.has_open_request}
                          onClick={() => openDockDrawer(dock.id)}
                          className={cn(
                            'min-h-[44px] w-full rounded font-label text-label-sm transition-colors duration-state-change',
                            !canRequest || dock.has_open_request
                              ? 'bg-light-surface-container text-light-on-surface-variant border border-light-outline-variant cursor-not-allowed'
                              : 'bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover',
                          )}
                        >
                          {dock.has_open_request ? 'Request Sent' : 'Request Feature'}
                        </button>
                      </div>
                    );
                  })}
                </section>
              ) : (
                /* My Requests Tab */
                <section
                  id="dock-requests"
                  aria-label="My Feature Requests"
                  className="bg-light-surface border border-light-outline-variant rounded-lg divide-y divide-light-outline-variant"
                >
                  {requestsList.length === 0 ? (
                    <div className="p-gutter-xl text-center font-body text-body-sm text-light-on-surface-variant">
                      No feature requests yet. Use any locked card to request access.
                    </div>
                  ) : (
                    requestsList.map((req) => (
                      <div
                        key={req.id}
                        className="p-gutter-lg flex flex-wrap items-center justify-between gap-gutter-md"
                      >
                        <div>
                          <p className="font-label text-label-lg text-light-on-surface">
                            {req.dock_name}
                          </p>
                          <p className="font-body text-body-sm text-light-on-surface-variant">
                            Requested {formatIstDate(req.created_at)}
                            {req.note ? ` · "${req.note}"` : ''}
                          </p>
                        </div>
                        <span
                          className={cn(
                            'px-gutter-sm py-gutter-xs rounded-full font-label text-label-sm',
                            req.status === 'approved'
                              ? 'bg-safety-green-bg text-on-safety-green-bg'
                              : req.status === 'declined'
                                ? 'bg-safety-red-bg text-on-safety-red-bg'
                                : 'bg-safety-amber-bg text-on-safety-amber-bg',
                          )}
                        >
                          {req.status === 'approved'
                            ? 'Approved'
                            : req.status === 'declined'
                              ? 'Declined'
                              : 'Reviewing'}
                        </span>
                      </div>
                    ))
                  )}
                </section>
              )}
            </>
          )}
        </main>
      </div>

      {/* 1-Click Request Slide-Over Drawer (Stitch a10) */}
      {drawerOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="req-drawer-title"
          className="fixed inset-0 z-40 flex justify-end bg-light-on-surface/20"
        >
          <form
            onSubmit={(e) => void handleSubmitRequest(e)}
            className="w-full max-w-md bg-light-surface h-full border-l border-light-outline-variant p-gutter-xl flex flex-col justify-between"
          >
            <div className="flex flex-col gap-gutter-lg">
              <div className="flex items-center justify-between">
                <h2
                  id="req-drawer-title"
                  className="font-headline text-headline-md text-light-on-surface"
                >
                  {drawerCustomMode
                    ? 'Request Custom Feature'
                    : `Request ${selectedDock?.name ?? 'Feature'}`}
                </h2>
                <button
                  type="button"
                  aria-label="Close request drawer"
                  onClick={closeDrawer}
                  className="w-9 h-9 rounded flex items-center justify-center text-light-on-surface-variant hover:bg-light-surface-container"
                >
                  <X className="w-5 h-5" aria-hidden="true" />
                </button>
              </div>

              {drawerCustomMode ? (
                <label className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Feature area
                  </span>
                  <select
                    value={selectedDockId}
                    onChange={(e) => setSelectedDockId(e.target.value)}
                    className="min-h-[40px] px-gutter-md rounded border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
                  >
                    {docksList
                      .filter((d) => !d.has_open_request)
                      .map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                  </select>
                </label>
              ) : null}

              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Optional note for our team
                </span>
                <textarea
                  rows={4}
                  value={requestNote}
                  onChange={(e) => setRequestNote(e.target.value)}
                  maxLength={500}
                  placeholder="Tell us how your clinic plans to use this..."
                  className="w-full p-gutter-md rounded border border-light-outline-variant font-body text-body-sm focus:border-light-primary focus:ring-1 focus:ring-light-primary"
                />
              </label>

              {drawerError ? (
                <p
                  role="alert"
                  className="rounded border border-safety-red/30 bg-safety-red-bg text-on-safety-red-bg px-gutter-md py-gutter-sm font-body text-body-sm"
                >
                  {drawerError}
                </p>
              ) : null}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] w-full rounded bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover disabled:opacity-60 font-label text-label-lg transition-colors duration-state-change"
            >
              {submitting ? 'Sending...' : 'Send Request'}
            </button>
          </form>
        </div>
      ) : null}

      <ClinicalToast
        visible={toastMsg !== null}
        message={toastMsg ?? ''}
        onDismiss={() => setToastMsg(null)}
      />
    </div>
  );
}
