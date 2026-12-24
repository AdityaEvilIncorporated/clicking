import type { AdminIntegrationKind, AdminIntegrationsResponse } from '../../lib/admin-api';
import { DataModeCard } from './DataModeCard';
import { IntegrationCard } from './IntegrationCard';
import { KIND_ORDER, type CardDraft } from './integration-drafts';
import type { IntegrationsState } from './use-integrations';

export interface IntegrationsTabProps {
  data: AdminIntegrationsResponse;
  drafts: Record<AdminIntegrationKind, CardDraft>;
  integrations: IntegrationsState;
}

export function IntegrationsTab({ data, drafts, integrations }: IntegrationsTabProps) {
  return (
    <section className="flex flex-col gap-6">
      <DataModeCard data={data} integrations={integrations} />

      <div className="grid items-start gap-4 lg:grid-cols-2">
        {KIND_ORDER.map((kind) => (
          <IntegrationCard
            key={kind}
            kind={kind}
            data={data}
            drafts={drafts}
            integrations={integrations}
          />
        ))}
      </div>
    </section>
  );
}
