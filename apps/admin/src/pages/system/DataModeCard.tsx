import { cn } from '@clinic-os/ui';
import { CheckCircle2 } from 'lucide-react';
import type { AdminIntegrationsResponse } from '../../lib/admin-api';
import type { IntegrationsState } from './use-integrations';

export interface DataModeCardProps {
  data: AdminIntegrationsResponse;
  integrations: IntegrationsState;
}

export function DataModeCard({ data, integrations }: DataModeCardProps) {
  const { confirmReal, setConfirmReal, modeBusy, onSwitchMode } = integrations;

  return (
    <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card flex flex-col gap-gutter-md">
      <div className="flex flex-wrap items-start justify-between gap-gutter-md">
        <div>
          <h2 className="font-title text-title-md text-light-on-surface">
            Data Mode &amp; India Residency Gate
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            {data.data_mode === 'synthetic'
              ? 'Synthetic mode allows AI Studio (gemini_dev), mock providers, and dev OTP display for synthetic cases only.'
              : 'Real mode enforces India-resident providers only (Vertex Mumbai / Azure+Bedrock India, GCS asia-south1 / Postgres) and blocks all dev/mock providers.'}
          </p>
        </div>
        {data.data_mode === 'real' && (
          <button
            type="button"
            disabled={modeBusy}
            onClick={() => void onSwitchMode('synthetic')}
            className="min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container-low disabled:opacity-50"
          >
            Switch back to Synthetic Mode
          </button>
        )}
      </div>

      {data.data_mode === 'synthetic' && (
        <div className="bg-light-surface-container-low border border-light-outline-variant rounded-lg p-gutter-md flex flex-col gap-gutter-sm">
          <p className="font-label text-label-sm text-light-on-surface">
            Prerequisites to enable Real Patient Mode:
          </p>
          <ul className="grid grid-cols-1 md:grid-cols-2 gap-gutter-xs font-body text-body-sm">
            <li className="flex items-center gap-gutter-xs">
              <CheckCircle2
                className={cn(
                  'w-4 h-4 shrink-0',
                  data.real_mode_eligible.checks.india_ai_configured &&
                    data.real_mode_eligible.checks.india_ai_tested
                    ? 'text-safety-green'
                    : 'text-light-outline',
                )}
              />
              <span>India-only AI provider configured &amp; tested</span>
            </li>
            <li className="flex items-center gap-gutter-xs">
              <CheckCircle2
                className={cn(
                  'w-4 h-4 shrink-0',
                  data.real_mode_eligible.checks.scribe_eval_passed
                    ? 'text-safety-green'
                    : 'text-light-outline',
                )}
              />
              <span>T-021 eval gate passed on owner clips (0% halluc, ≥ 92% F1)</span>
            </li>
          </ul>

          <label className="flex items-start gap-gutter-sm pt-gutter-xs cursor-pointer">
            <input
              type="checkbox"
              checked={confirmReal}
              onChange={(e) => setConfirmReal(e.target.checked)}
              className="mt-0.5 rounded border-light-outline text-clinical-teal focus:ring-clinical-teal"
            />
            <span className="font-body text-body-sm text-light-on-surface">
              I confirm the pilot agreement is signed, DPDP patient consent is live, and no
              synthetic-only providers remain active.
            </span>
          </label>

          <div className="flex flex-wrap items-center justify-between gap-gutter-sm pt-gutter-xs">
            <span className="font-body text-body-sm text-light-on-surface-variant">
              {data.real_mode_eligible.reasons[0] ?? 'All technical checks passed.'}
            </span>
            <button
              type="button"
              disabled={modeBusy || !confirmReal || !data.real_mode_eligible.ok}
              onClick={() => void onSwitchMode('real')}
              className="min-h-[40px] px-gutter-md rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm disabled:opacity-40 disabled:cursor-not-allowed transition-colors duration-state-change"
            >
              Switch to Real Mode
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
