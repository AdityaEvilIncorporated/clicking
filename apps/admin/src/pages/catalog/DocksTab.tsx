import { Table } from '@clinic-os/ui';
import type { AdminCatalogResponse } from '../../lib/admin-api';
import { TIER_WORDS } from './tier-badge';

export interface DocksTabProps {
  data: AdminCatalogResponse;
}

export function DocksTab({ data }: DocksTabProps) {
  return (
    <section data-testid="catalog-docks-overview" className="flex flex-col gap-2">
      <p className="text-soma-muted">
        {data.docks.length} features:{' '}
        {(['mvp', 'v1', 'v2', 'shell'] as const)
          .map((tier) => `${TIER_WORDS[tier]} ${data.docks.filter((d) => d.tier === tier).length}`)
          .join(', ')}
      </p>
      <Table
        caption="All features"
        minWidth={640}
        rows={data.docks}
        rowKey={(d) => d.id}
        columns={[
          {
            id: 'name',
            header: 'Feature',
            cell: (d) => (
              <>
                <strong className="font-semibold">{d.name}</strong>
                <span className="block text-soma-sm text-soma-muted">{d.id}</span>
              </>
            ),
          },
          { id: 'tier', header: 'Stage', cell: (d) => TIER_WORDS[d.tier] },
          { id: 'what', header: 'What it does', cell: (d) => d.description },
          {
            id: 'plans',
            header: 'Plans',
            numeric: true,
            cell: (d) => `${d.plan_count} / ${data.plans.length}`,
          },
        ]}
      />
    </section>
  );
}
