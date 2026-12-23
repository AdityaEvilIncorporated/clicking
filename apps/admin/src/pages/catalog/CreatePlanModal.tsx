import { X } from 'lucide-react';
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
            <label htmlFor="plan-name" className="font-label text-label-sm text-light-on-surface">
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
              <label htmlFor="plan-key" className="font-label text-label-sm text-light-on-surface">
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
  );
}
