import { cn } from '@clinic-os/ui';
import type { AdminIntegrationsResponse } from '../../lib/admin-api';
import type { AiOpsState } from './use-ai-ops';

export interface AiOpsTabProps {
  data: AdminIntegrationsResponse;
  aiOpsState: AiOpsState;
}

export function AiOpsTab({ data, aiOpsState }: AiOpsTabProps) {
  const { aiOps, aiOpsLoading, aiOpsError, loadAiOps } = aiOpsState;

  return (
    <section className="flex flex-col gap-gutter-lg">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-gutter-md tabular-nums">
        <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            Active AI Provider
          </span>
          <p className="font-title text-title-md text-light-on-surface mt-gutter-xs">
            {data.resolved.ai?.provider_id ?? 'mock'}
          </p>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Source: {data.resolved.ai?.source ?? 'default'} · Mode: {data.data_mode}
          </p>
        </div>

        <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            T-021 Scribe Live Gate
          </span>
          <p
            className={cn(
              'font-title text-title-md mt-gutter-xs',
              data.real_mode_eligible.checks.scribe_eval_passed ||
                (aiOps?.summary.passing_runs ?? 0) > 0
                ? 'text-safety-green'
                : 'text-safety-amber',
            )}
          >
            {data.real_mode_eligible.checks.scribe_eval_passed ||
            (aiOps?.summary.passing_runs ?? 0) > 0
              ? 'Passed (0% Hallucinations)'
              : 'Awaiting owner_clips eval'}
          </p>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Requires 0% hallucinated doses &amp; ≥ 92% drug F1
          </p>
        </div>

        <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            Eval Runs Summary
          </span>
          <p className="font-title text-title-md text-light-on-surface mt-gutter-xs">
            {aiOps
              ? `${aiOps.summary.passing_runs} / ${aiOps.summary.total_runs} passing`
              : aiOpsLoading
                ? 'Loading…'
                : '—'}
          </p>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            {aiOps?.summary.best_f1 !== null && aiOps?.summary.best_f1 !== undefined
              ? `Best F1 ${(aiOps.summary.best_f1 * 100).toFixed(1)}% · ${aiOps.summary.total_hallucinated_rows} halluc.`
              : 'No eval runs recorded yet'}
          </p>
        </div>

        <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            COGS Guardrail
          </span>
          <p className="font-title text-title-md text-light-on-surface mt-gutter-xs">
            ≤ ₹1,000 / clinic / mo
          </p>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            {aiOps
              ? `${aiOps.summary.scribe_live_clinics} clinics live · Mumbai residency`
              : 'Zero credit card stack · Mumbai residency'}
          </p>
        </div>
      </div>

      <div
        data-testid="ai-ops-runs"
        className="bg-light-surface border border-light-outline-variant rounded-xl overflow-hidden shadow-card"
      >
        <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant flex items-center justify-between gap-gutter-sm">
          <div>
            <h2 className="font-title text-title-md text-light-on-surface">
              Scribe Eval Gate Runs
            </h2>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Metrics only — zero transcripts, audio, PII, or secrets are stored or returned.
            </p>
          </div>
          <button
            type="button"
            disabled={aiOpsLoading}
            onClick={() => void loadAiOps()}
            className="min-h-[36px] px-gutter-md rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container-low disabled:opacity-50"
          >
            {aiOpsLoading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        {aiOpsError && !aiOps ? (
          <p className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
            Eval run history unavailable ({aiOpsError}).
          </p>
        ) : !aiOps || aiOps.runs.length === 0 ? (
          <p className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
            No scribe eval runs recorded yet. Runs are imported strictly from{' '}
            <code className="font-mono text-mono-sm">pnpm evals --json</code> via{' '}
            <code className="font-mono text-mono-sm">pnpm record-eval</code>.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface-variant">
                  <th className="py-gutter-sm px-gutter-lg">Clinic &amp; Dataset</th>
                  <th className="py-gutter-sm px-gutter-md">Provider / Mode</th>
                  <th className="py-gutter-sm px-gutter-md text-right">Cases</th>
                  <th className="py-gutter-sm px-gutter-md text-right">Drug F1</th>
                  <th className="py-gutter-sm px-gutter-md text-right">Halluc.</th>
                  <th className="py-gutter-sm px-gutter-md">Gate</th>
                  <th className="py-gutter-sm px-gutter-lg text-right">Recorded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant font-body text-body-sm tabular-nums">
                {aiOps.runs.map((run) => (
                  <tr key={run.id}>
                    <td className="py-gutter-sm px-gutter-lg">
                      <p className="font-label text-label-sm text-light-on-surface">
                        {run.clinic_name}
                      </p>
                      <p className="font-mono text-mono-sm text-light-on-surface-variant">
                        {run.dataset} · {run.pipeline_version}
                      </p>
                    </td>
                    <td className="py-gutter-sm px-gutter-md font-mono text-mono-sm text-light-on-surface-variant">
                      {run.provider} · {run.ai_mode}
                    </td>
                    <td className="py-gutter-sm px-gutter-md text-right">{run.cases}</td>
                    <td className="py-gutter-sm px-gutter-md text-right font-mono text-mono-sm">
                      {(run.f1 * 100).toFixed(1)}%
                    </td>
                    <td
                      className={cn(
                        'py-gutter-sm px-gutter-md text-right font-mono text-mono-sm',
                        run.hallucinated_rows === 0 ? 'text-safety-green' : 'text-safety-red',
                      )}
                    >
                      {run.hallucinated_rows}
                    </td>
                    <td className="py-gutter-sm px-gutter-md">
                      <span
                        className={cn(
                          'px-gutter-sm py-0.5 rounded-full font-label text-label-sm',
                          run.passes_gate
                            ? 'bg-safety-green-bg text-on-safety-green-bg'
                            : 'bg-safety-amber-bg text-on-safety-amber-bg',
                        )}
                      >
                        {run.passes_gate ? 'Pass' : 'Blocked'}
                      </span>
                    </td>
                    <td className="py-gutter-sm px-gutter-lg text-right text-light-on-surface-variant">
                      {new Date(run.recorded_at).toLocaleDateString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
