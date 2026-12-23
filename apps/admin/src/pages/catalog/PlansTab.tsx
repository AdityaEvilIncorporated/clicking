import { cn } from '@clinic-os/ui';
import { Plus } from 'lucide-react';
import { formatInrPaise, type AdminCatalogResponse } from '../../lib/admin-api';

export interface PlansTabProps {
  data: AdminCatalogResponse;
  openCreateModal: () => void;
}

export function PlansTab({ data, openCreateModal }: PlansTabProps) {
  return (
    <section
      data-testid="catalog-plans-builder"
      className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md tabular-nums"
    >
      {data.plans.map((plan) => (
        <article
          key={plan.id}
          className={cn(
            'bg-light-surface border rounded-xl p-gutter-lg flex flex-col gap-gutter-sm shadow-card',
            plan.active ? 'border-light-outline-variant' : 'border-dashed border-light-outline',
          )}
        >
          <div className="flex items-start justify-between gap-gutter-xs">
            <div>
              <h2 className="font-title text-title-md text-light-on-surface">{plan.name}</h2>
              <p className="font-mono text-mono-sm text-light-on-surface-variant">{plan.key}</p>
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
  );
}
