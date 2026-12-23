// State and submit logic for the Create Plan window.
import { useEffect, useState, type FormEvent } from 'react';
import { createAdminPlan, type AdminCatalogDock, type AdminCatalogPlan } from '../../lib/admin-api';

export function derivePlanKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+$/g, '')
    .slice(0, 48);
}

export function useCreatePlan(
  docks: AdminCatalogDock[] | undefined,
  onCreated: (plan: AdminCatalogPlan) => void,
) {
  const [createOpen, setCreateOpen] = useState(false);
  const [planName, setPlanName] = useState('');
  const [planKey, setPlanKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [priceInr, setPriceInr] = useState('2499');
  const [planActive, setPlanActive] = useState(true);
  const [selectedDockIds, setSelectedDockIds] = useState<string[]>([]);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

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
    setSelectedDockIds(docks?.filter((d) => d.tier === 'mvp').map((d) => d.id) ?? []);
    setCreateError(null);
    setCreateOpen(true);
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

  async function onSubmitPlan(e: FormEvent) {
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
      onCreated(res.plan);
      setCreateOpen(false);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Unable to create plan');
    } finally {
      setCreateBusy(false);
    }
  }

  return {
    createOpen,
    setCreateOpen,
    planName,
    setPlanName,
    planKey,
    setPlanKey,
    keyEdited,
    setKeyEdited,
    priceInr,
    setPriceInr,
    planActive,
    setPlanActive,
    selectedDockIds,
    setSelectedDockIds,
    createBusy,
    createError,
    previewPaise: parsedPaise(),
    openCreateModal,
    onSubmitPlan,
  };
}

export type CreatePlanState = ReturnType<typeof useCreatePlan>;
