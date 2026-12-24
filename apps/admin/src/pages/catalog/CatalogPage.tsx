import { useEffect, useState } from 'react';
import { ClinicalToast, cn, TableSkeleton } from '@clinic-os/ui';
import { AlertTriangle, Plus } from 'lucide-react';
import {
  formatInrPaise,
  getAdminCatalog,
  togglePlanDock,
  updateAdminPlan,
  type AdminCatalogDock,
  type AdminCatalogPlan,
  type AdminCatalogResponse,
} from '../../lib/admin-api';
import { CreatePlanModal } from './CreatePlanModal';
import { DocksTab } from './DocksTab';
import { EditPlanModal } from './EditPlanModal';
import { MatrixTab } from './MatrixTab';
import { PlansTab } from './PlansTab';
import { useCreatePlan } from './use-create-plan';

export interface CatalogPageProps {
  initialData?: AdminCatalogResponse;
}

type CatalogTab = 'matrix' | 'plans' | 'docks';

export function CatalogPage({ initialData }: CatalogPageProps) {
  const [tab, setTab] = useState<CatalogTab>('matrix');
  const [data, setData] = useState<AdminCatalogResponse | null>(initialData ?? null);
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busyCell, setBusyCell] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ plan: AdminCatalogPlan; mode: 'edit' | 'copy' } | null>(
    null,
  );

  const createPlan = useCreatePlan(data?.docks, (plan) => {
    setData((prev) => {
      if (!prev) return prev;
      const nextPlans = [...prev.plans, plan].sort(
        (a, b) => a.monthly_price_paise - b.monthly_price_paise,
      );
      const nextDocks = prev.docks.map((d) => ({
        ...d,
        plan_count: nextPlans.filter((p) => p.dock_ids.includes(d.id)).length,
      }));
      return { ...prev, plans: nextPlans, docks: nextDocks };
    });
    setToast(`Created plan ${plan.name} (${formatInrPaise(plan.monthly_price_paise)}/mo)`);
  });
  const { createOpen, openCreateModal } = createPlan;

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

  async function onRetire(plan: AdminCatalogPlan) {
    setError(null);
    try {
      await updateAdminPlan(plan.id, {
        name: plan.name,
        monthly_price_paise: plan.monthly_price_paise,
        active: !plan.active,
      });
      setToast(`${plan.name} ${plan.active ? 'retired' : 'in use again'}`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update the template');
    }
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
            Plans are starting templates. Changing, copying or retiring one does not change existing
            clinics.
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
          {tab === 'matrix' && (
            <MatrixTab data={data} busyCell={busyCell} onToggleCell={onToggleCell} />
          )}
          {tab === 'plans' && (
            <PlansTab
              data={data}
              openCreateModal={openCreateModal}
              onEdit={(plan) => setEditing({ plan, mode: 'edit' })}
              onCopy={(plan) => setEditing({ plan, mode: 'copy' })}
              onRetire={(plan) => void onRetire(plan)}
            />
          )}
          {tab === 'docks' && <DocksTab data={data} />}
        </>
      ) : null}

      {editing && (
        <EditPlanModal
          {...editing}
          onClose={() => setEditing(null)}
          onDone={(message) => {
            setEditing(null);
            setToast(message);
            void refresh();
          }}
        />
      )}

      {createOpen && <CreatePlanModal data={data} form={createPlan} />}
    </div>
  );
}
