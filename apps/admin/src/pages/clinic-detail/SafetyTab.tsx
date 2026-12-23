import { cn } from '@clinic-os/ui';
import { ShieldAlert } from 'lucide-react';
import type { AdminClinicDetail } from '../../lib/admin-api';

export interface SafetyTabProps {
  detail: AdminClinicDetail;
}

export function SafetyTab({ detail }: SafetyTabProps) {
  return (
    <section className="flex flex-col gap-gutter-md">
      <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg flex flex-col gap-gutter-md shadow-card">
        <div className="flex items-center gap-gutter-xs">
          <ShieldAlert className="w-4 h-4 text-clinical-teal" aria-hidden="true" />
          <h2 className="font-title text-title-md text-light-on-surface">Scribe Evaluation Runs</h2>
        </div>
        {detail.scribe.recent_evals.length === 0 ? (
          <p className="font-body text-body-sm text-light-on-surface-variant">
            No eval runs recorded for this clinic yet.
          </p>
        ) : (
          <div className="divide-y divide-light-outline-variant tabular-nums">
            {detail.scribe.recent_evals.map((ev) => (
              <div
                key={ev.id}
                className="py-gutter-sm flex flex-wrap items-center justify-between gap-gutter-sm"
              >
                <div>
                  <p className="font-label text-label-sm text-light-on-surface">
                    {ev.dataset} · {ev.provider} ({ev.ai_mode})
                  </p>
                  <p className="font-mono text-mono-sm text-light-on-surface-variant">
                    {ev.cases} cases · F1 {(ev.f1 * 100).toFixed(2)}% · {ev.hallucinated_rows}{' '}
                    hallucinated
                  </p>
                </div>
                <span
                  className={cn(
                    'px-gutter-sm py-0.5 rounded-full font-label text-label-sm',
                    ev.passes_gate
                      ? 'bg-safety-green-bg text-on-safety-green-bg'
                      : 'bg-safety-red-bg text-on-safety-red-bg',
                  )}
                >
                  {ev.passes_gate ? 'PASS' : 'FAIL'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
