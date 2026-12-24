// Change a template's name and price, or make a copy of it.
import { useState, type FormEvent } from 'react';
import { Dialog, Field, FilledButton, WordAction } from '@clinic-os/ui';
import { Problem } from '../../components/bits';
import { copyAdminPlan, updateAdminPlan, type AdminCatalogPlan } from '../../lib/admin-api';
import { derivePlanKey } from './use-create-plan';

export interface EditPlanModalProps {
  plan: AdminCatalogPlan;
  mode: 'edit' | 'copy';
  onClose: () => void;
  onDone: (message: string) => void;
}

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
    <Dialog
      open
      title={mode === 'copy' ? `Copy ${plan.name}` : `Edit ${plan.name}`}
      onClose={onClose}
      actions={
        <>
          <WordAction onClick={onClose}>Cancel</WordAction>
          <FilledButton type="submit" form="edit-plan" busy={busy} busyLabel="Saving">
            {mode === 'copy' ? 'Make the copy' : 'Save template'}
          </FilledButton>
        </>
      }
    >
      <form id="edit-plan" onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
        <p className="text-soma-muted">Existing clinics do not change.</p>
        <Problem text={error} />
        <Field
          label="Name"
          autoFocus
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {mode === 'edit' && (
          <Field
            label="Price a month, ₹"
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
        )}
      </form>
    </Dialog>
  );
}
