import { Table, WordAction } from '@clinic-os/ui';
import { Facts, Heading } from '../../components/bits';
import type { AdminIntegrationsResponse } from '../../lib/admin-api';
import type { AiOpsState } from './use-ai-ops';

export interface AiOpsTabProps {
  data: AdminIntegrationsResponse;
  aiOpsState: AiOpsState;
}

export function AiOpsTab({ data, aiOpsState }: AiOpsTabProps) {
  const { aiOps, aiOpsLoading, aiOpsError, loadAiOps } = aiOpsState;
  const passed =
    data.real_mode_eligible.checks.scribe_eval_passed || (aiOps?.summary.passing_runs ?? 0) > 0;
  const best = aiOps?.summary.best_f1;

  return (
    <section className="flex flex-col gap-6">
      <Facts
        label="Voice summary"
        items={[
          [
            'AI provider',
            `${data.resolved.ai?.provider_id ?? 'mock'} (${data.resolved.ai?.source === 'config' ? 'set here' : 'the default'})`,
          ],
          [
            'Accuracy gate (no made-up doses, medicine names at least 92%)',
            passed ? 'Passed' : 'Waiting for a test on the owner’s recordings',
          ],
          [
            'Test runs passing',
            aiOps
              ? `${aiOps.summary.passing_runs} of ${aiOps.summary.total_runs}`
              : aiOpsLoading
                ? 'Loading'
                : 'Not known',
          ],
          ...(aiOps
            ? ([
                [
                  'Best medicine score',
                  best === null || best === undefined
                    ? 'No runs yet'
                    : `${(best * 100).toFixed(1)}%`,
                ],
                ['Made-up doses in all runs', aiOps.summary.total_hallucinated_rows],
                ['Clinics with voice on', aiOps.summary.scribe_live_clinics],
              ] as const)
            : []),
        ]}
      />

      <div data-testid="ai-ops-runs" className="flex flex-col gap-2">
        <Heading
          action={
            <WordAction busy={aiOpsLoading} busyLabel="Refreshing" onClick={() => void loadAiOps()}>
              Refresh
            </WordAction>
          }
        >
          Voice test runs
        </Heading>
        <p className="text-soma-muted">
          Scores only. No transcripts, audio or personal details are stored or shown.
        </p>
        {aiOpsError && !aiOps ? (
          <p className="text-soma-red">Test run history did not load ({aiOpsError}).</p>
        ) : !aiOps || aiOps.runs.length === 0 ? (
          <p className="text-soma-muted">
            No test runs recorded yet. They come from <code>pnpm evals --json</code> through{' '}
            <code>pnpm record-eval</code>.
          </p>
        ) : (
          <Table
            caption="Voice test runs"
            minWidth={680}
            rows={aiOps.runs}
            rowKey={(run) => run.id}
            columns={[
              {
                id: 'clinic',
                header: 'Clinic and test',
                cell: (run) => (
                  <>
                    <strong className="font-semibold">{run.clinic_name}</strong>
                    <span className="block text-soma-sm text-soma-muted">
                      {run.dataset}, {run.pipeline_version}
                    </span>
                  </>
                ),
              },
              {
                id: 'provider',
                header: 'Provider',
                cell: (run) => `${run.provider} (${run.ai_mode})`,
              },
              { id: 'cases', header: 'Cases', numeric: true, cell: (run) => run.cases },
              {
                id: 'f1',
                header: 'Medicine score',
                numeric: true,
                cell: (run) => `${(run.f1 * 100).toFixed(1)}%`,
              },
              {
                id: 'made',
                header: 'Made-up doses',
                numeric: true,
                cell: (run) => (
                  <span className={run.hallucinated_rows ? 'text-soma-red' : ''}>
                    {run.hallucinated_rows}
                  </span>
                ),
              },
              { id: 'gate', header: 'Gate', cell: (run) => (run.passes_gate ? 'Pass' : 'Blocked') },
              {
                id: 'when',
                header: 'Recorded',
                cell: (run) => new Date(run.recorded_at).toLocaleDateString('en-IN'),
              },
            ]}
          />
        )}
      </div>
    </section>
  );
}
