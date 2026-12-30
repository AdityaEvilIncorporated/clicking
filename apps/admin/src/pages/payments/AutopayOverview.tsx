import { useState } from 'react';
import { Dialog, FilledButton, MessageLine, WordAction } from '@clinic-os/ui';
import { Loaded } from '../../components/SomaPage';
import {
  getAutopayOverview,
  setAutopayLive,
  tickAutopaySetup,
  type AutopaySetupStep,
} from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';
import { AutopaySetupList, missingSteps } from './AutopaySetupList';
import { KeysProblem } from './KeysProblem';
import { CONNECTION_WORDS, dayWords } from './words';

/** The payment company in use, the switch for real money, and clinics that need a look. */
export function AutopayOverview({ onOpen }: { onOpen: (clinicId: string) => void }) {
  const { data, failed, reload } = useLoad(getAutopayOverview);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      void reload();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Nothing was changed');
    } finally {
      setAsking(false);
      setBusy(false);
    }
  };

  const change = (live: boolean) => save(() => setAutopayLive(live));
  const tick = (step: AutopaySetupStep, done: boolean) =>
    void save(() => tickAutopaySetup(step, done));
  const missing = data?.setup ? missingSteps(data.setup) : [];

  return (
    <section aria-label="Online payments" className="flex flex-col gap-3">
      <h2 className="text-soma-h2 font-semibold">Online payments</h2>
      {problem && (
        <MessageLine tone="danger" lead="Did not work.">
          {problem}
        </MessageLine>
      )}
      <Loaded
        label="Loading online payments"
        data={data}
        failed={failed}
        onRetry={() => void reload()}
      >
        {({ connection, last_check_on, differences, keys_state = null, late = [], setup }) => (
          <>
            <p>
              {CONNECTION_WORDS[connection]}
              {last_check_on && ` Last compared on ${dayWords(last_check_on)}.`}
            </p>
            <KeysProblem state={keys_state} />
            {late.length > 0 && (
              <MessageLine tone="warn" lead="Choose a new first charge date.">
                The old one is too near, so these clinics can’t see their terms.
                <span className="flex flex-wrap gap-x-6">
                  {late.map((d) => (
                    <WordAction key={d.clinic_id} onClick={() => onOpen(d.clinic_id)}>
                      {d.clinic_name}
                    </WordAction>
                  ))}
                </span>
              </MessageLine>
            )}
            {differences.length > 0 && (
              <MessageLine tone="warn" lead="Some payments don’t match the payment company.">
                <span className="flex flex-wrap gap-x-6">
                  {differences.map((d) => (
                    <WordAction key={d.clinic_id} onClick={() => onOpen(d.clinic_id)}>
                      {d.clinic_name}
                    </WordAction>
                  ))}
                </span>
              </MessageLine>
            )}
            {setup && (
              <AutopaySetupList
                connection={connection}
                keysState={keys_state}
                setup={setup}
                busy={busy}
                onTick={tick}
              />
            )}
            {(connection === 'live_off' || connection === 'live') && (
              <div>
                {connection === 'live' ? (
                  <WordAction disabled={busy} onClick={() => void change(false)}>
                    Turn off real money
                  </WordAction>
                ) : (
                  <WordAction onClick={() => setAsking(true)}>Turn on real money</WordAction>
                )}
              </div>
            )}
          </>
        )}
      </Loaded>
      {asking && (
        <Dialog
          open
          title="Turn on real money"
          onClose={() => setAsking(false)}
          actions={
            <>
              <WordAction onClick={() => setAsking(false)}>Cancel</WordAction>
              <FilledButton busy={busy} busyLabel="Turning on" onClick={() => void change(true)}>
                Turn on real money
              </FilledButton>
            </>
          }
        >
          <p>
            From now on, clinics can pay their bills online, and autopay takes money from clinics
            that approve it. Saving other keys turns this off again.
          </p>
          {missing.length > 0 && (
            <p className="text-soma-amber">Not done yet: {missing.join(', ')}.</p>
          )}
        </Dialog>
      )}
    </section>
  );
}
