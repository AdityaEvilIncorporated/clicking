import { FilledButton, WordAction } from '@clinic-os/ui';
import { Check, Heading } from '../../components/bits';
import type { AdminIntegrationsResponse } from '../../lib/admin-api';
import type { IntegrationsState } from './use-integrations';

export interface DataModeCardProps {
  data: AdminIntegrationsResponse;
  integrations: IntegrationsState;
}

export function DataModeCard({ data, integrations }: DataModeCardProps) {
  const { confirmReal, setConfirmReal, modeBusy, onSwitchMode } = integrations;

  const checks = data.real_mode_eligible.checks;
  return (
    <div className="flex flex-col gap-3 bg-soma-band p-4">
      <Heading
        action={
          data.data_mode === 'real' && (
            <WordAction disabled={modeBusy} onClick={() => void onSwitchMode('synthetic')}>
              Switch back to test data
            </WordAction>
          )
        }
      >
        Test or real data
      </Heading>
      <p>
        {data.data_mode === 'synthetic'
          ? 'With test data, free test providers and sign-in codes shown on screen are allowed.'
          : 'With real data, only providers in India are used and test providers are blocked.'}
      </p>

      {data.data_mode === 'synthetic' && (
        <>
          <ul>
            <li>
              India-only AI provider set up and tested:{' '}
              <strong>
                {checks.india_ai_configured && checks.india_ai_tested ? 'Done' : 'Not yet'}
              </strong>
            </li>
            <li>
              Voice test passed on the owner’s recordings:{' '}
              <strong>{checks.scribe_eval_passed ? 'Done' : 'Not yet'}</strong>
            </li>
          </ul>
          <Check
            label="I confirm the pilot agreement is signed, patient consent is live, and no test-only providers remain active."
            checked={confirmReal}
            onChange={setConfirmReal}
          />
          <div className="flex flex-wrap items-center justify-between gap-4">
            <span className="text-soma-muted">
              {data.real_mode_eligible.reasons[0] ?? 'All technical checks passed.'}
            </span>
            <FilledButton
              disabled={modeBusy || !confirmReal || !data.real_mode_eligible.ok}
              onClick={() => void onSwitchMode('real')}
            >
              Switch to real data
            </FilledButton>
          </div>
        </>
      )}
    </div>
  );
}
