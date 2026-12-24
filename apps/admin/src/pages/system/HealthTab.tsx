import { Table } from '@clinic-os/ui';
import { Facts, Heading } from '../../components/bits';
import type { AdminAiOpsResponse, AdminIntegrationsResponse } from '../../lib/admin-api';

export interface HealthTabProps {
  data: AdminIntegrationsResponse;
  aiOps: AdminAiOpsResponse | null;
}

export function HealthTab({ data, aiOps }: HealthTabProps) {
  return (
    <section className="flex flex-col gap-6">
      <Facts
        label="System"
        items={[
          ['Live updates', data.resolved.realtime?.provider_id ?? 'postgres'],
          ['File storage', data.resolved.storage?.provider_id ?? 'postgres'],
          ['Data mode', data.data_mode === 'real' ? 'Real patient data' : 'Test data'],
          ...(aiOps
            ? ([
                ['Open feature requests', aiOps.health.pending_requests],
                ['Clinics', aiOps.health.total_clinics],
                ['History entries', aiOps.health.audit_events_count],
              ] as const)
            : []),
        ]}
      />
      <div className="flex flex-col gap-2">
        <Heading>Recent changes to connections</Heading>
        {data.audit.length === 0 ? (
          <p className="text-soma-muted">No changes recorded yet.</p>
        ) : (
          <Table
            caption="Recent changes to connections"
            minWidth={640}
            rows={data.audit}
            rowKey={(ev) => ev.id}
            columns={[
              { id: 'action', header: 'Change', cell: (ev) => ev.action },
              { id: 'target', header: 'What', cell: (ev) => ev.target },
              {
                id: 'meta',
                header: 'Details',
                cell: (ev) => <span className="break-all">{JSON.stringify(ev.metadata)}</span>,
              },
              {
                id: 'time',
                header: 'When',
                cell: (ev) => new Date(ev.created_at).toLocaleString('en-IN'),
              },
            ]}
          />
        )}
      </div>
    </section>
  );
}
