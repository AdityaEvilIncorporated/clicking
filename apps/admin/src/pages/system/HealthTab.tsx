import type { AdminAiOpsResponse, AdminIntegrationsResponse } from '../../lib/admin-api';

export interface HealthTabProps {
  data: AdminIntegrationsResponse;
  aiOps: AdminAiOpsResponse | null;
}

export function HealthTab({ data, aiOps }: HealthTabProps) {
  return (
    <section className="flex flex-col gap-gutter-lg">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md tabular-nums">
        <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            Realtime &amp; Outbox
          </span>
          <p className="font-title text-title-md text-safety-green mt-gutter-xs">
            {data.resolved.realtime?.provider_id ?? 'postgres'} · Healthy
          </p>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            {aiOps ? `${aiOps.health.pending_requests} open dock requests` : 'SSE active'}
          </p>
        </div>
        <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            Storage &amp; Residency
          </span>
          <p className="font-title text-title-md text-light-on-surface mt-gutter-xs">
            {data.resolved.storage?.provider_id ?? 'postgres'} · ap-south-1
          </p>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Audio wiped ≤ 5 min post-consult
          </p>
        </div>
        <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            Platform Control &amp; Mode
          </span>
          <p className="font-title text-title-md text-light-on-surface mt-gutter-xs">
            {data.data_mode === 'real' ? 'Real Patient Mode' : 'Synthetic Mode'}
          </p>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            {aiOps
              ? `${aiOps.health.total_clinics} clinics · ${aiOps.health.audit_events_count} audit events`
              : `${data.audit.length} recent audit events`}
          </p>
        </div>
      </div>

      <div className="bg-light-surface border border-light-outline-variant rounded-xl overflow-hidden shadow-card">
        <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant flex items-center justify-between">
          <h2 className="font-title text-title-md text-light-on-surface">
            Integrations &amp; Platform Audit Trail
          </h2>
          <span className="font-mono text-mono-sm text-light-on-surface-variant">
            {data.audit.length} recent events
          </span>
        </div>
        {data.audit.length === 0 ? (
          <p className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
            No configuration changes recorded yet.
          </p>
        ) : (
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface-variant">
                <th className="py-gutter-sm px-gutter-lg">Action</th>
                <th className="py-gutter-sm px-gutter-md">Target</th>
                <th className="py-gutter-sm px-gutter-md">Metadata</th>
                <th className="py-gutter-sm px-gutter-lg text-right">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-light-outline-variant font-body text-body-sm tabular-nums">
              {data.audit.map((ev) => (
                <tr key={ev.id}>
                  <td className="py-gutter-sm px-gutter-lg font-mono text-mono-sm text-light-on-surface">
                    {ev.action}
                  </td>
                  <td className="py-gutter-sm px-gutter-md font-mono text-mono-sm text-light-on-surface-variant">
                    {ev.target}
                  </td>
                  <td className="py-gutter-sm px-gutter-md font-mono text-mono-sm text-light-on-surface-variant">
                    {JSON.stringify(ev.metadata)}
                  </td>
                  <td className="py-gutter-sm px-gutter-lg text-right text-light-on-surface-variant">
                    {new Date(ev.created_at).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
