import { useEffect, useState } from 'react';
import { FilledButton, SkeletonRows, Tabs } from '@clinic-os/ui';
import { Problem, Saved } from '../../components/bits';
import { SomaPage } from '../../components/SomaPage';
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
      setToast(`${dock.name} ${nextEnabled ? 'added to' : 'removed from'} ${plan.name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update plan dock');
    } finally {
      setBusyCell(null);
    }
  }

  return (
    <SomaPage
      title="Plans and features"
      intro="Plans are starting templates. Changing, copying or retiring one does not change existing clinics."
      action={<FilledButton onClick={openCreateModal}>Create Plan</FilledButton>}
    >
      <Saved text={toast} onClose={() => setToast(null)} />
      <Problem text={error} onRetry={() => void refresh()} />

      {loading && !data ? (
        <SkeletonRows label="Loading the plans" rows={6} />
      ) : data ? (
        <Tabs
          label="Plans and features"
          value={tab}
          onChange={setTab}
          tabs={[
            {
              id: 'matrix',
              label: 'Features by plan',
              content: <MatrixTab data={data} busyCell={busyCell} onToggleCell={onToggleCell} />,
            },
            {
              id: 'plans',
              label: 'Plans',
              content: (
                <PlansTab
                  data={data}
                  onEdit={(plan) => setEditing({ plan, mode: 'edit' })}
                  onCopy={(plan) => setEditing({ plan, mode: 'copy' })}
                  onRetire={(plan) => void onRetire(plan)}
                />
              ),
            },
            { id: 'docks', label: 'All features', content: <DocksTab data={data} /> },
          ]}
        />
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
    </SomaPage>
  );
}
