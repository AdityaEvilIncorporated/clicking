import { cn, Table, WordAction } from '@clinic-os/ui';
import {
  formatInrPaise,
  type AdminCatalogDock,
  type AdminCatalogPlan,
  type AdminCatalogResponse,
} from '../../lib/admin-api';
import { isUnbuiltFeature } from '@clinic-os/schemas';
import { TIER_WORDS } from './tier-badge';

export interface MatrixTabProps {
  data: AdminCatalogResponse;
  busyCell: string | null;
  onToggleCell: (plan: AdminCatalogPlan, dock: AdminCatalogDock) => Promise<void>;
}

export function MatrixTab({ data, busyCell, onToggleCell }: MatrixTabProps) {
  return (
    <section data-testid="catalog-matrix">
      {data.plans.length === 0 || data.docks.length === 0 ? (
        <p className="text-soma-muted">No plans or features yet. Create a plan to start.</p>
      ) : (
        <Table
          caption="Features by plan"
          minWidth={220 + data.plans.length * 130}
          rows={data.docks}
          rowKey={(dock) => dock.id}
          columns={[
            {
              id: 'dock',
              header: 'Feature',
              cell: (dock) => (
                <>
                  <strong className="font-semibold">{dock.name}</strong>
                  <span className="block text-soma-sm text-soma-muted">
                    {TIER_WORDS[dock.tier]}, {dock.id}
                  </span>
                </>
              ),
            },
            ...data.plans.map((plan) => ({
              id: plan.id,
              header: `${plan.name}, ${formatInrPaise(plan.monthly_price_paise)}/mo`,
              cell: (dock: AdminCatalogDock) => {
                const included = plan.dock_ids.includes(dock.id);
                const busy = busyCell === `${plan.id}:${dock.id}`;
                // An unbuilt one can only be taken out of a plan, never put in.
                const unbuilt = isUnbuiltFeature(dock.id) && !included;
                const word = included ? 'Included' : unbuilt ? 'Not built yet' : 'OFF';
                return (
                  <WordAction
                    data-testid={`matrix-cell-${plan.key}-${dock.id}`}
                    aria-pressed={included}
                    aria-label={`${dock.name} in ${plan.name}: ${word}`}
                    disabled={busy || unbuilt}
                    className={cn(!included && 'text-soma-muted')}
                    onClick={() => void onToggleCell(plan, dock)}
                  >
                    {busy ? 'Saving' : word}
                  </WordAction>
                );
              },
            })),
          ]}
        />
      )}
    </section>
  );
}
