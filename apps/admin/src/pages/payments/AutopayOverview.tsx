import { useState } from 'react';
import { Dialog, FilledButton, MessageLine, WordAction } from '@clinic-os/ui';
import { Loaded } from '../../components/SomaPage';
import { getAutopayOverview, setAutopayLive } from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';
import { CONNECTION_WORDS, dayWords } from './words';

/** The payment company in use, the switch for real money, and clinics that need a look. */
export function AutopayOverview({ onOpen }: { onOpen: (clinicId: string) => void }) {
  const { data, failed, reload } = useLoad(getAutopayOverview);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const change = async (live: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      await setAutopayLive(live);
      void reload();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Nothing was changed');
    } finally {
      setAsking(false);
      setBusy(false);
    }
  };

  return (
    <section aria-label="Autopay" className="flex flex-col gap-3">
      <h2 className="text-soma-h2 font-semibold">Autopay</h2>
      {problem && (
        <MessageLine tone="danger" lead="Did not work.">
          {problem}
        </MessageLine>
      )}
      <Loaded label="Loading autopay" data={data} failed={failed} onRetry={() => void reload()}>
        {({ connection, last_check_on, differences }) => (
          <>
            <p>
              {CONNECTION_WORDS[connection]}
              {last_check_on && ` Last compared on ${dayWords(last_check_on)}.`}
            </p>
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
            From now on, autopay takes money from clinics that approve it. Saving other keys turns
            this off again.
          </p>
        </Dialog>
      )}
    </section>
  );
}
