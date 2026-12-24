// Change a template's name and price, or make a copy of it.
import { useState, type FormEvent } from 'react';
import { copyAdminPlan, updateAdminPlan, type AdminCatalogPlan } from '../../lib/admin-api';
import { derivePlanKey } from './use-create-plan';

export interface EditPlanModalProps {
  plan: AdminCatalogPlan;
  mode: 'edit' | 'copy';
  onClose: () => void;
  onDone: (message: string) => void;
}

const INPUT =
  'min-h-[44px] w-full px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-md';

export function EditPlanModal({ plan, mode, onClose, onDone }: EditPlanModalProps) {
  const [name, setName] = useState(mode === 'copy' ? `${plan.name} copy` : plan.name);
  const [price, setPrice] = useState(String(plan.monthly_price_paise / 100));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const paise = Math.round(Number(price) * 100);
    const key = derivePlanKey(name);
    if (!name.trim()) return setError('Enter a name.');
    if (mode === 'edit' && (!price.trim() || !Number.isFinite(paise) || paise < 0)) {
      return setError('Enter the monthly price in rupees.');
    }
    if (mode === 'copy' && key.length < 2) return setError('Use letters in the name.');
    setBusy(true);
    setError(null);
    try {
      if (mode === 'copy') {
        await copyAdminPlan(plan.id, { key, name: name.trim() });
      } else {
        await updateAdminPlan(plan.id, {
          name: name.trim(),
          monthly_price_paise: paise,
          active: plan.active,
        });
      }
      onDone(mode === 'copy' ? `Copied to ${name.trim()}` : `Saved ${name.trim()}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save the template');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-obsidian/50 flex items-center justify-center p-gutter-md"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-plan-title"
        onSubmit={(e) => void submit(e)}
        className="w-full max-w-md bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg flex flex-col gap-gutter-md shadow-card"
      >
        <h2 id="edit-plan-title" className="font-title text-title-md text-light-on-surface">
          {mode === 'copy' ? `Copy ${plan.name}` : `Edit ${plan.name}`}
        </h2>
        <p className="font-body text-body-sm text-light-on-surface-variant">
          Existing clinics do not change.
        </p>
        {error && (
          <p role="alert" className="font-label text-label-sm text-safety-red">
            {error}
          </p>
        )}
        <label className="flex flex-col gap-gutter-xs font-label text-label-sm">
          Name
          <input
            autoFocus
            className={INPUT}
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {mode === 'edit' && (
          <label className="flex flex-col gap-gutter-xs font-label text-label-sm">
            Price a month, ₹
            <input
              className={INPUT}
              inputMode="decimal"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
          </label>
        )}
        <div className="flex justify-end gap-gutter-sm">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-gutter-md rounded-lg font-label text-label-sm"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="min-h-[44px] px-gutter-lg rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm disabled:opacity-60"
          >
            {mode === 'copy' ? 'Make the copy' : 'Save template'}
          </button>
        </div>
      </form>
    </div>
  );
}
