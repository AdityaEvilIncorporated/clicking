import { FilledButton, MessageLine, WordAction } from '@clinic-os/ui';
import { useEffect, useRef, useState } from 'react';
import type { ClinicDownload } from '../lib/clinic-download';
import { useOffline } from './useOffline';

type State =
  | { is: 'ready' }
  | { is: 'working'; step: string }
  | { is: 'done'; result: ClinicDownload }
  | { is: 'failed'; error: string };

/** The owner's copy of everything the clinic recorded (T-145). */
export function DownloadData({ clinicName }: { clinicName: string }) {
  const [state, setState] = useState<State>({ is: 'ready' });
  const running = useRef<AbortController | null>(null);
  const offline = useOffline();
  useEffect(() => () => running.current?.abort(), []);

  const start = async () => {
    const stop = new AbortController();
    running.current = stop;
    setState({ is: 'working', step: 'Starting' });
    try {
      const { downloadClinic, saveFile } = await import('../lib/clinic-download');
      const result = await downloadClinic({
        clinicName,
        signal: stop.signal,
        onStep: (step) => {
          if (!stop.signal.aborted) setState({ is: 'working', step });
        },
      });
      saveFile(result.file, result.name);
      setState({ is: 'done', result });
    } catch (err) {
      if (stop.signal.aborted) return;
      const known = err instanceof Error && err.name === 'DownloadError';
      setState({
        is: 'failed',
        error: known ? err.message : 'The download could not be finished. Try again.',
      });
    }
  };

  const working = state.is === 'working';
  return (
    <div className="flex flex-col items-start gap-3">
      <h2 className="text-soma-h2 font-semibold">Download all data</h2>
      <p>
        Take a copy of all your clinic&apos;s records whenever you like: patients, visits,
        prescriptions, lab results, appointments, bills and payments. You get one zip file with an
        Excel file, the prescription PDFs and the lab reports.
      </p>
      <p className="text-soma-muted">
        It holds private patient records, so save it only on a computer you trust. Each download is
        noted in the activity log.
      </p>
      <div className="flex flex-wrap items-center gap-5">
        <FilledButton busy={working} disabled={offline} onClick={() => void start()}>
          {working ? 'Downloading' : 'Download all data'}
        </FilledButton>
        {working ? (
          <WordAction
            onClick={() => {
              running.current?.abort();
              setState({ is: 'ready' });
            }}
          >
            Stop
          </WordAction>
        ) : null}
      </div>
      {working ? (
        <p role="status" className="tabular-nums">
          {state.step}. Keep this page open.
        </p>
      ) : null}
      {state.is === 'failed' ? <MessageLine tone="danger" lead={state.error} /> : null}
      {state.is === 'done' ? (
        <MessageLine lead="Your data is downloaded.">
          Look for “{state.result.name}” in your downloads.
          {state.result.missing > 0
            ? ` ${state.result.missing} older ${state.result.missing === 1 ? 'prescription or report has' : 'prescriptions or reports have'} no saved PDF. The details are in the Excel file.`
            : ''}
        </MessageLine>
      ) : null}
    </div>
  );
}
