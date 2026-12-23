import { useEffect, useState } from 'react';
import { ClinicalToast, TableSkeleton, cn } from '@clinic-os/ui';
import { AlertTriangle, Check, Plus, X } from 'lucide-react';
import {
  createAdminPlan,
  formatInrPaise,
  getAdminCatalog,
  togglePlanDock,
  type AdminCatalogDock,
  type AdminCatalogPlan,
  type AdminCatalogResponse,
} from '../lib/admin-api';

export interface CatalogPageProps {
  initialData?: AdminCatalogResponse;
}

type CatalogTab = 'matrix' | 'plans' | 'docks';

const TIER_BADGE: Record<AdminCatalogDock['tier'], { label: string; className: string }> = {
  mvp: {
    label: 'MVP',
    className: 'bg-light-primary-container text-light-on-primary-container',
  },
  v1: {
    label: 'V1',
    className: 'bg-ai-indigo-soft text-ai-indigo',
  },
  v2: {
    label: 'V2',
    className: 'bg-safety-amber-bg text-on-safety-amber-bg',
  },
  shell: {
    label: 'SHELL',
    className: 'bg-light-surface-container text-light-on-surface-variant',
  },
};

function derivePlanKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+$/g, '')
    .slice(0, 48);
}

export function CatalogPage({ initialData }: CatalogPageProps) {
  const [tab, setTab] = useState<CatalogTab>('matrix');
  const [data, setData] = useState<AdminCatalogResponse | null>(initialData ?? null);
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busyCell, setBusyCell] = useState<string | null>(null);

  // Create Plan Modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [planName, setPlanName] = useState('');
  const [planKey, setPlanKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [priceInr, setPriceInr] = useState('2499');
  const [planActive, setPlanActive] = useState(true);
  const [selectedDockIds, setSelectedDockIds] = useState<string[]>([]);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const res = await getAdminCatalog();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load catalog');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!initialData) void refresh();
  }, [initialData]);

  useEffect(() => {
    if (!createOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCreateOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [createOpen]);

  function openCreateModal() {
    setPlanName('');
    setPlanKey('');
    setKeyEdited(false);
    setPriceInr('2499');
    setPlanActive(true);
    setSelectedDockIds(data?.docks.filter((d) => d.tier === 'mvp').map((d) => d.id) ?? []);
    setCreateError(null);
    setCreateOpen(true);
  }

  async function onToggleCell(plan: AdminCatalogPlan, dock: AdminCatalogDock) {
    const cellKey = `${plan.id}:${dock.id}`;
    const currentlyIncluded = plan.dock_ids.includes(dock.id);
    const nextEnabled = !currentlyIncluded;
    setBusyCell(cellKey);
    setError(null);
    try {
      const res = await togglePlanDock(plan.id, dock.id, { enabled: nextEnabled });
      setData((prev) => {
        if (!prev) return prev;
        const nextPlans = prev.plans.map((p) =>
          p.id === plan.id ? { ...p, dock_ids: res.dock_ids } : p,
        );
        const nextDocks = prev.docks.map((d) => ({
          ...d,
          plan_count: nextPlans.filter((p) => p.dock_ids.includes(d.id)).length,
        }));
        return { ...prev, plans: nextPlans, docks: nextDocks };
      });
      setToast(`${dock.name} ${nextEnabled ? 'enabled' : 'removed'} in ${plan.name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update plan dock');
    } finally {
      setBusyCell(null);
    }
  }

  function parsedPaise(): number | null {
    const trimmed = priceInr.trim();
    if (!trimmed) return 0;
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 0) return null;
    const paise = Math.round(num * 100);
    if (paise > 100_000_000) return null;
    return paise;
  }

  async function onSubmitPlan(e: React.FormEvent) {
    e.preventDefault();
    const paise = parsedPaise();
    const name = planName.trim();
    const key = planKey.trim();
    if (!name) {
      setCreateError('Plan name is required.');
      return;
    }
    if (!/^[a-z][a-z0-9_]*$/.test(key) || key.length < 2) {
      setCreateError(
        'Plan key must be lowercase snake_case (at least 2 chars, starting with a letter).',
      );
      return;
    }
    if (paise === null) {
      setCreateError('Enter a valid monthly price in INR.');
      return;
    }

    setCreateBusy(true);
    setCreateError(null);
    try {
      const res = await createAdminPlan({
        key,
        name,
        monthly_price_paise: paise,
        active: planActive,
        dock_ids: selectedDockIds,
      });
      setData((prev) => {
        if (!prev) return prev;
        const nextPlans = [...prev.plans, res.plan].sort(
          (a, b) => a.monthly_price_paise - b.monthly_price_paise,
        );
        const nextDocks = prev.docks.map((d) => ({
          ...d,
          plan_count: nextPlans.filter((p) => p.dock_ids.includes(d.id)).length,
        }));
        return { ...prev, plans: nextPlans, docks: nextDocks };
      });
      setCreateOpen(false);
      setToast(
        `Created plan ${res.plan.name} (${formatInrPaise(res.plan.monthly_price_paise)}/mo)`,
      );
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Unable to create plan');
    } finally {
      setCreateBusy(false);
    }
  }

  const previewPaise = parsedPaise();

  return (
    <div className="flex-1 p-gutter-xl max-w-6xl mx-auto w-full flex flex-col gap-gutter-xl">
      <ClinicalToast
        visible={Boolean(toast)}
        message={toast ?? ''}
        position="fixed"
        onDismiss={() => setToast(null)}
      />

      <header className="flex flex-wrap items-center justify-between gap-gutter-md">
        <div>
          <h1 className="font-headline text-headline-lg text-light-on-surface">
            Plans, Catalog &amp; Entitlement Matrix
          </h1>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Click any matrix cell to toggle a dock in a plan live across subscribed clinics.
          </p>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          className="min-h-[40px] px-gutter-md rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm inline-flex items-center gap-gutter-xs transition-colors duration-state-change"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>Create Plan</span>
        </button>
      </header>

      {/* Stitch b5 3 Crisp Tabs */}
      <div className="border-b border-light-outline-variant flex items-center gap-gutter-lg">
        {(
          [
            { id: 'matrix', label: 'Entitlement Matrix' },
            { id: 'plans', label: 'Plans Builder' },
            { id: 'docks', label: 'Dock Catalog & Rollout' },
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
        <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg">
          <TableSkeleton rows={6} />
        </div>
      ) : data ? (
        <>
          {/* Tab 1: Plans × Docks Interactive Matrix */}
          {tab === 'matrix' && (
            <section
              data-testid="catalog-matrix"
              className="bg-light-surface border border-light-outline-variant rounded-xl overflow-x-auto shadow-card"
            >
              {data.plans.length === 0 || data.docks.length === 0 ? (
                <div className="p-gutter-xl text-center font-body text-body-sm text-light-on-surface-variant">
                  No plans or docks configured yet. Create a plan to populate the entitlement
                  matrix.
                </div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface-variant">
                      <th className="py-gutter-sm px-gutter-lg min-w-[220px]">Dock</th>
                      {data.plans.map((p) => (
                        <th
                          key={p.id}
                          className="py-gutter-sm px-gutter-md text-center min-w-[130px]"
                        >
                          <p className="text-light-on-surface font-label text-label-sm">{p.name}</p>
                          <p className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                            {formatInrPaise(p.monthly_price_paise)}/mo
                          </p>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-light-outline-variant font-body text-body-sm">
                    {data.docks.map((dock) => {
                      const tierStyle = TIER_BADGE[dock.tier];
                      return (
                        <tr key={dock.id}>
                          <td className="py-gutter-md px-gutter-lg">
                            <div className="flex items-center gap-gutter-sm">
                              <span className="font-label text-label-lg text-light-on-surface">
                                {dock.name}
                              </span>
                              <span
                                className={cn(
                                  'px-1.5 py-0.5 rounded font-mono text-mono-sm uppercase',
                                  tierStyle.className,
                                )}
                              >
                                {tierStyle.label}
                              </span>
                            </div>
                            <p className="font-mono text-mono-sm text-light-on-surface-variant">
                              {dock.id}
                            </p>
                          </td>
                          {data.plans.map((plan) => {
                            const included = plan.dock_ids.includes(dock.id);
                            const cellKey = `${plan.id}:${dock.id}`;
                            const isBusy = busyCell === cellKey;
                            return (
                              <td key={cellKey} className="py-gutter-md px-gutter-md text-center">
                                <button
                                  type="button"
                                  data-testid={`matrix-cell-${plan.key}-${dock.id}`}
                                  aria-pressed={included}
                                  aria-label={`${dock.name} in ${plan.name}: ${included ? 'Included' : 'OFF'}`}
                                  disabled={isBusy}
                                  onClick={() => void onToggleCell(plan, dock)}
                                  className={cn(
                                    'min-w-[88px] px-gutter-sm py-gutter-xs rounded font-label text-label-sm inline-flex items-center justify-center gap-1 transition-colors duration-state-change disabled:opacity-60',
                                    included
                                      ? 'bg-safety-green-bg text-on-safety-green-bg hover:bg-safety-green-bg/80'
                                      : 'bg-light-surface-container text-light-on-surface-variant hover:bg-light-surface-container-high',
                                  )}
                                >
                                  {included && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                                  <span>{isBusy ? 'Saving…' : included ? 'Included' : 'OFF'}</span>
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>
          )}

          {/* Tab 2: Plans Builder */}
          {tab === 'plans' && (
            <section
              data-testid="catalog-plans-builder"
              className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md tabular-nums"
            >
              {data.plans.map((plan) => (
                <article
                  key={plan.id}
                  className={cn(
                    'bg-light-surface border rounded-xl p-gutter-lg flex flex-col gap-gutter-sm shadow-card',
                    plan.active
                      ? 'border-light-outline-variant'
                      : 'border-dashed border-light-outline',
                  )}
                >
                  <div className="flex items-start justify-between gap-gutter-xs">
                    <div>
                      <h2 className="font-title text-title-md text-light-on-surface">
                        {plan.name}
                      </h2>
                      <p className="font-mono text-mono-sm text-light-on-surface-variant">
                        {plan.key}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'px-gutter-sm py-0.5 rounded-full font-label text-label-sm',
                        plan.active
                          ? 'bg-safety-green-bg text-on-safety-green-bg'
                          : 'bg-light-surface-container text-light-on-surface-variant',
                      )}
                    >
                      {plan.active ? 'Active' : 'Archived'}
                    </span>
                  </div>
                  <p className="font-headline text-headline-md text-light-on-surface">
                    {formatInrPaise(plan.monthly_price_paise)} / mo
                  </p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    {plan.dock_ids.length} included docks · {plan.active_clinics_count} active{' '}
                    {plan.active_clinics_count === 1 ? 'clinic' : 'clinics'}
                  </p>
                </article>
              ))}

              <button
                type="button"
                onClick={openCreateModal}
                className="min-h-[140px] border border-dashed border-light-outline-variant hover:border-clinical-teal rounded-xl p-gutter-lg flex flex-col items-center justify-center gap-gutter-xs text-light-on-surface-variant hover:text-clinical-teal transition-colors duration-state-change"
              >
                <Plus className="w-5 h-5" aria-hidden="true" />
                <span className="font-label text-label-sm">New Plan</span>
              </button>
            </section>
          )}

          {/* Tab 3: Dock Catalog & Rollout */}
          {tab === 'docks' && (
            <section
              data-testid="catalog-docks-overview"
              className="bg-light-surface border border-light-outline-variant rounded-xl overflow-hidden shadow-card"
            >
              <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant flex flex-wrap items-center justify-between gap-gutter-sm">
                <p className="font-title text-title-md text-light-on-surface">
                  {data.docks.length} Pre-Coded Docks · Tier &amp; Plan Coverage
                </p>
                <div className="flex items-center gap-gutter-xs font-mono text-mono-sm">
                  {(['mvp', 'v1', 'v2', 'shell'] as const).map((tier) => (
                    <span
                      key={tier}
                      className={cn(
                        'px-gutter-sm py-0.5 rounded uppercase',
                        TIER_BADGE[tier].className,
                      )}
                    >
                      {tier}: {data.docks.filter((d) => d.tier === tier).length}
                    </span>
                  ))}
                </div>
              </div>
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface-variant">
                    <th className="py-gutter-sm px-gutter-lg">Dock</th>
                    <th className="py-gutter-sm px-gutter-md">Tier</th>
                    <th className="py-gutter-sm px-gutter-md">Description</th>
                    <th className="py-gutter-sm px-gutter-lg text-right">Plans</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-light-outline-variant font-body text-body-sm tabular-nums">
                  {data.docks.map((dock) => {
                    const tierStyle = TIER_BADGE[dock.tier];
                    return (
                      <tr key={dock.id}>
                        <td className="py-gutter-md px-gutter-lg">
                          <p className="font-label text-label-lg text-light-on-surface">
                            {dock.name}
                          </p>
                          <p className="font-mono text-mono-sm text-light-on-surface-variant">
                            {dock.id}
                          </p>
                        </td>
                        <td className="py-gutter-md px-gutter-md">
                          <span
                            className={cn(
                              'px-gutter-sm py-0.5 rounded font-mono text-mono-sm uppercase',
                              tierStyle.className,
                            )}
                          >
                            {tierStyle.label}
                          </span>
                        </td>
                        <td className="py-gutter-md px-gutter-md text-light-on-surface-variant">
                          {dock.description}
                        </td>
                        <td className="py-gutter-md px-gutter-lg text-right font-mono text-mono-sm text-light-on-surface">
                          {dock.plan_count} / {data.plans.length}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          )}
        </>
      ) : null}

      {/* Create Plan Modal (INR → paise) */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 bg-obsidian/50 flex items-center justify-center p-gutter-md"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCreateOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-plan-title"
            className="w-full max-w-lg bg-light-surface border border-light-outline-variant rounded-xl shadow-card overflow-hidden"
          >
            <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant flex items-center justify-between">
              <h2 id="create-plan-title" className="font-title text-title-md text-light-on-surface">
                Create Subscription Plan
              </h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setCreateOpen(false)}
                className="p-1 rounded-lg text-light-on-surface-variant hover:bg-light-surface-container"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={(e) => void onSubmitPlan(e)}
              className="p-gutter-lg flex flex-col gap-gutter-md"
            >
              {createError && (
                <div
                  role="alert"
                  className="px-gutter-sm py-gutter-xs rounded-lg bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm"
                >
                  {createError}
                </div>
              )}

              <div className="flex flex-col gap-gutter-xs">
                <label
                  htmlFor="plan-name"
                  className="font-label text-label-sm text-light-on-surface"
                >
                  Plan Name
                </label>
                <input
                  id="plan-name"
                  type="text"
                  required
                  value={planName}
                  onChange={(e) => {
                    const next = e.target.value;
                    setPlanName(next);
                    if (!keyEdited) setPlanKey(derivePlanKey(next));
                  }}
                  placeholder="e.g. Growth Plus"
                  className="min-h-[40px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-md text-light-on-surface"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                <div className="flex flex-col gap-gutter-xs">
                  <label
                    htmlFor="plan-key"
                    className="font-label text-label-sm text-light-on-surface"
                  >
                    Plan Key
                  </label>
                  <input
                    id="plan-key"
                    type="text"
                    required
                    value={planKey}
                    onChange={(e) => {
                      setKeyEdited(true);
                      setPlanKey(e.target.value);
                    }}
                    placeholder="growth_plus"
                    className="min-h-[40px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-mono text-mono-sm text-light-on-surface"
                  />
                </div>

                <div className="flex flex-col gap-gutter-xs">
                  <label
                    htmlFor="plan-price-inr"
                    className="font-label text-label-sm text-light-on-surface"
                  >
                    Monthly Price (INR ₹)
                  </label>
                  <input
                    id="plan-price-inr"
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={priceInr}
                    onChange={(e) => setPriceInr(e.target.value)}
                    className="min-h-[40px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-mono text-mono-sm text-light-on-surface tabular-nums"
                  />
                  <span
                    data-testid="plan-price-paise-preview"
                    className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums"
                  >
                    {previewPaise !== null
                      ? `Stored as ${previewPaise.toLocaleString('en-IN')} paise`
                      : 'Invalid INR amount'}
                  </span>
                </div>
              </div>

              <label className="flex items-center gap-gutter-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={planActive}
                  onChange={(e) => setPlanActive(e.target.checked)}
                  className="rounded border-light-outline text-clinical-teal focus:ring-clinical-teal"
                />
                <span className="font-body text-body-sm text-light-on-surface">
                  Active (available for new clinic subscriptions)
                </span>
              </label>

              {data && data.docks.length > 0 && (
                <div className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface">
                    Included Docks ({selectedDockIds.length} selected)
                  </span>
                  <div className="max-h-44 overflow-y-auto border border-light-outline-variant rounded-lg p-gutter-sm grid grid-cols-1 sm:grid-cols-2 gap-gutter-xs bg-light-surface-container-low">
                    {data.docks.map((dock) => {
                      const checked = selectedDockIds.includes(dock.id);
                      return (
                        <label
                          key={dock.id}
                          className="flex items-center gap-gutter-xs py-0.5 cursor-pointer font-body text-body-sm text-light-on-surface"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedDockIds((prev) =>
                                e.target.checked
                                  ? [...prev, dock.id]
                                  : prev.filter((id) => id !== dock.id),
                              );
                            }}
                            className="rounded border-light-outline text-clinical-teal focus:ring-clinical-teal"
                          />
                          <span className="truncate">{dock.name}</span>
                          <span className="font-mono text-mono-sm text-light-on-surface-variant uppercase ml-auto">
                            {dock.tier}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-gutter-sm pt-gutter-sm border-t border-light-outline-variant">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container-low"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createBusy}
                  className="min-h-[40px] px-gutter-md rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm disabled:opacity-60 transition-colors duration-state-change"
                >
                  {createBusy ? 'Creating…' : 'Create Plan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
