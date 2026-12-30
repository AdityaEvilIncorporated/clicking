import { Field, FilledButton, MessageLine, WordAction } from '@clinic-os/ui';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { authClient, fetchMe } from '../lib/auth-client';
import type { ClinicDownload } from '../lib/clinic-download';
import { useOffline } from '@clinic-os/offline/react';

type State =
  | { is: 'ready' }
  | { is: 'working'; step: string }
  /** `email` is null when the code comes from the authenticator app. */
  | { is: 'code'; email: string | null }
  | { is: 'done'; result: ClinicDownload };

const FAILED = 'The download could not be finished. Try again.';
const WRONG_CODE = 'That code is wrong or too old. Use the newest one.';

/** The owner's copy of everything the clinic recorded (T-145). */
export function DownloadData({ clinicName }: { clinicName: string }) {
  const [state, setState] = useState<State>({ is: 'ready' });
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [checking, setChecking] = useState(false);
  const running = useRef<AbortController | null>(null);
  const offline = useOffline();
  useEffect(() => () => running.current?.abort(), []);

  const askForCode = async (method: 'app' | 'email') => {
    if (method === 'app') {
      setState({ is: 'code', email: null });
      return;
    }
    const email = (await fetchMe())?.user.email;
    const sent = email
      ? await authClient.emailOtp.sendVerificationOtp({ email, type: 'sign-in' })
      : null;
    if (!email || !sent || sent.error) {
      setState({ is: 'ready' });
      setError(sent?.error?.message ?? 'The code could not be sent. Try again.');
      return;
    }
    setState({ is: 'code', email });
  };

  const start = async () => {
    const stop = new AbortController();
    running.current = stop;
    setError(null);
    setCode('');
    setState({ is: 'working', step: 'Starting' });
    try {
      const { CodeNeeded, downloadClinic, saveFile } = await import('../lib/clinic-download');
      try {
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
        if (!(err instanceof CodeNeeded) || stop.signal.aborted) throw err;
        await askForCode(err.method);
      }
    } catch (err) {
      if (stop.signal.aborted) return;
      setState({ is: 'ready' });
      setError(err instanceof Error && err.name === 'DownloadError' ? err.message : FAILED);
    }
  };

  const enter = async (event: FormEvent) => {
    event.preventDefault();
    if (state.is !== 'code') return;
    setError(null);
    setChecking(true);
    try {
      const otp = code.trim();
      const res =
        state.email === null
          ? await authClient.twoFactor.verifyTotp({ code: otp })
          : await authClient.signIn.emailOtp({ email: state.email, otp });
      if (res.error) {
        setError(res.error.status === 429 ? 'Too many tries. Wait 15 minutes.' : WRONG_CODE);
        return;
      }
    } catch {
      setError('The code could not be checked. Try again.');
      return;
    } finally {
      setChecking(false);
    }
    await start();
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
      {state.is === 'code' ? (
        <form className="flex flex-col items-start gap-3" onSubmit={(e) => void enter(e)}>
          <p role="status">
            {state.email === null
              ? 'To be sure it is you, enter the code from your authenticator app.'
              : `To be sure it is you, enter the 6-digit code we sent to ${state.email}.`}
          </p>
          <div className="flex flex-wrap items-end gap-5">
            <Field
              label="6-digit code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="w-36"
            />
            <FilledButton
              type="submit"
              busy={checking}
              disabled={offline || code.trim().length !== 6}
            >
              Check and download
            </FilledButton>
            <WordAction
              onClick={() => {
                setError(null);
                setState({ is: 'ready' });
              }}
            >
              Cancel
            </WordAction>
          </div>
        </form>
      ) : (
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
      )}
      {working ? (
        <p role="status" className="tabular-nums">
          {state.step}. Keep this page open.
        </p>
      ) : null}
      {error ? <MessageLine tone="danger" lead={error} /> : null}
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
