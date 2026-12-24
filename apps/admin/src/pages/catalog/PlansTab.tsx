import { Table, WordAction } from '@clinic-os/ui';
import {
  formatInrPaise,
  type AdminCatalogPlan,
  type AdminCatalogResponse,
} from '../../lib/admin-api';

export interface PlansTabProps {
  data: AdminCatalogResponse;
  onEdit: (plan: AdminCatalogPlan) => void;
  onCopy: (plan: AdminCatalogPlan) => void;
  onRetire: (plan: AdminCatalogPlan) => void;
}

export function PlansTab({ data, onEdit, onCopy, onRetire }: PlansTabProps) {
  return (
    <section data-testid="catalog-plans-builder">
      <Table
        caption="Plans"
        minWidth={640}
        rows={data.plans}
        rowKey={(plan) => plan.id}
        columns={[
          {
            id: 'plan',
            header: 'Plan',
            cell: (plan) => (
              <>
                <strong className="font-semibold">{plan.name}</strong>
                <span className="block text-soma-sm text-soma-muted">{plan.key}</span>
              </>
            ),
          },
          {
            id: 'price',
            header: 'Price',
            numeric: true,
            cell: (plan) => `${formatInrPaise(plan.monthly_price_paise)} / mo`,
          },
          {
            id: 'features',
            header: 'Features',
            numeric: true,
            cell: (plan) => plan.dock_ids.length,
          },
          {
            id: 'clinics',
            header: 'Clinics',
            numeric: true,
            cell: (plan) => plan.active_clinics_count,
          },
          { id: 'status', header: 'Status', cell: (plan) => (plan.active ? 'Active' : 'Retired') },
          {
            id: 'actions',
            header: 'Actions',
            cell: (plan) => (
              <span className="flex flex-wrap gap-x-4">
                {(
                  [
                    ['Edit', onEdit],
                    ['Copy', onCopy],
                    [plan.active ? 'Retire' : 'Use again', onRetire],
                  ] as const
                ).map(([label, run]) => (
                  <WordAction
                    key={label}
                    aria-label={`${label} ${plan.name}`}
                    onClick={() => run(plan)}
                  >
                    {label}
                  </WordAction>
                ))}
              </span>
            ),
          },
        ]}
      />
    </section>
  );
}
