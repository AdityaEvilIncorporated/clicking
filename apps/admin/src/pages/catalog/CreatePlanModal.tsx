import { Dialog, Field, FilledButton, WordAction } from '@clinic-os/ui';
import { isUnbuiltFeature } from '@clinic-os/schemas';
import { Check, Problem } from '../../components/bits';
import type { AdminCatalogResponse } from '../../lib/admin-api';
import { derivePlanKey, type CreatePlanState } from './use-create-plan';

export interface CreatePlanModalProps {
  data: AdminCatalogResponse | null;
  form: CreatePlanState;
}

export function CreatePlanModal({ data, form }: CreatePlanModalProps) {
  const {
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
    previewPaise,
    onSubmitPlan,
  } = form;

  return (
    <Dialog
      open
      title="Create a plan"
      onClose={() => setCreateOpen(false)}
      className="max-h-[92vh] w-[min(34rem,calc(100vw-2rem))] overflow-y-auto"
      actions={
        <>
          <WordAction onClick={() => setCreateOpen(false)}>Cancel</WordAction>
          <FilledButton type="submit" form="create-plan" busy={createBusy} busyLabel="Creating">
            Create Plan
          </FilledButton>
        </>
      }
    >
      <form id="create-plan" onSubmit={(e) => void onSubmitPlan(e)} className="flex flex-col gap-4">
        <Problem text={createError} />
        <Field
          id="plan-name"
          label="Plan Name"
          required
          value={planName}
          onChange={(e) => {
            const next = e.target.value;
            setPlanName(next);
            if (!keyEdited) setPlanKey(derivePlanKey(next));
          }}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            id="plan-key"
            label="Plan Key"
            required
            value={planKey}
            onChange={(e) => {
              setKeyEdited(true);
              setPlanKey(e.target.value);
            }}
          />
          <div>
            <Field
              id="plan-price-inr"
              label="Monthly Price (INR ₹)"
              type="number"
              min="0"
              step="0.01"
              required
              value={priceInr}
              onChange={(e) => setPriceInr(e.target.value)}
            />
            <span
              data-testid="plan-price-paise-preview"
              className="text-soma-sm text-soma-muted tabular-nums"
            >
              {previewPaise !== null
                ? `Stored as ${previewPaise.toLocaleString('en-IN')} paise`
                : 'Invalid INR amount'}
            </span>
          </div>
        </div>
        <Check
          label="Active (can be chosen for new clinics)"
          checked={planActive}
          onChange={setPlanActive}
        />
        {data && data.docks.length > 0 && (
          <fieldset>
            <legend className="text-soma-sm text-soma-muted">
              Features included ({selectedDockIds.length} chosen)
            </legend>
            <div className="grid gap-x-4 sm:grid-cols-2">
              {data.docks.map((dock) => (
                <Check
                  key={dock.id}
                  label={isUnbuiltFeature(dock.id) ? `${dock.name} (not built yet)` : dock.name}
                  disabled={isUnbuiltFeature(dock.id)}
                  checked={selectedDockIds.includes(dock.id)}
                  onChange={(on) =>
                    setSelectedDockIds((prev) =>
                      on ? [...prev, dock.id] : prev.filter((id) => id !== dock.id),
                    )
                  }
                />
              ))}
            </div>
          </fieldset>
        )}
      </form>
    </Dialog>
  );
}
