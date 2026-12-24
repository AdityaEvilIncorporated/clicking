import { Table } from '@clinic-os/ui';
import { Heading } from '../../components/bits';
import type { AdminClinicDetail } from '../../lib/admin-api';

export interface SafetyTabProps {
  detail: AdminClinicDetail;
}

export function SafetyTab({ detail }: SafetyTabProps) {
  return (
    <section className="flex flex-col gap-2">
      <Heading>Voice tests</Heading>
      {detail.scribe.recent_evals.length === 0 ? (
        <p className="text-soma-muted">No voice test recorded for this clinic yet.</p>
      ) : (
        <Table
          caption="Voice tests"
          rows={detail.scribe.recent_evals}
          rowKey={(ev) => ev.id}
          columns={[
            {
              id: 'set',
              header: 'Test',
              cell: (ev) => `${ev.dataset}, ${ev.provider} (${ev.ai_mode})`,
            },
            { id: 'cases', header: 'Cases', numeric: true, cell: (ev) => ev.cases },
            {
              id: 'f1',
              header: 'Medicine score',
              numeric: true,
              cell: (ev) => `${(ev.f1 * 100).toFixed(2)}%`,
            },
            {
              id: 'made',
              header: 'Made-up doses',
              numeric: true,
              cell: (ev) => ev.hallucinated_rows,
            },
            {
              id: 'result',
              header: 'Result',
              cell: (ev) =>
                ev.passes_gate ? 'Passed' : <span className="text-soma-red">Failed</span>,
            },
          ]}
        />
      )}
    </section>
  );
}
