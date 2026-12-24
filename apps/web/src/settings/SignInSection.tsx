import { Field, FilledButton, MessageLine } from '@clinic-os/ui';
import { useState } from 'react';
import { authClient } from '../lib/auth-client';

/** The signed-in person's own authenticator code. */
export function SignInSection({ notify }: { notify: (message: string) => void }) {
  const [totpUri, setTotpUri] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fallback: string, work: () => Promise<string | null>) => {
    setError(null);
    setBusy(true);
    try {
      setError(await work());
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  };

  const enable = () =>
    run('Could not start the set up. Try again.', async () => {
      const res = await authClient.twoFactor.enable({ password: '' });
      if (res.error) return res.error.message ?? 'Could not start the set up. Try again.';
      const payload = res.data as { totpURI?: string; backupCodes?: string[] } | null;
      setTotpUri(payload?.totpURI ?? null);
      setBackupCodes(payload?.backupCodes ?? []);
      return null;
    });

  const verify = () =>
    run('Could not check the code. Try again.', async () => {
      const res = await authClient.twoFactor.verifyTotp({ code: code.trim() });
      if (res.error) return res.error.message ?? 'That code is not right.';
      setTotpUri(null);
      setCode('');
      notify('Two-step sign-in is on.');
      return null;
    });

  return (
    <section className="flex max-w-2xl flex-col items-start gap-3">
      <h1 className="font-soma-head text-soma-title">Two-step sign-in</h1>
      <p className="text-soma-muted">
        Also ask for a code from an authenticator app when you sign in.
      </p>
      {error && <MessageLine tone="danger" lead={error} />}
      {totpUri ? (
        <>
          <p>Add this setup address to your authenticator app, then enter the 6-digit code.</p>
          <code className="break-all">{totpUri}</code>
          {backupCodes.length > 0 && (
            <p className="text-soma-muted">Backup codes: {backupCodes.slice(0, 4).join(' · ')}</p>
          )}
          <div className="flex flex-wrap items-end gap-6">
            <Field
              label="6-digit code"
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="w-36"
            />
            <FilledButton busy={busy} onClick={() => void verify()}>
              Check the code
            </FilledButton>
          </div>
        </>
      ) : (
        <FilledButton busy={busy} busyLabel="Preparing" onClick={() => void enable()}>
          Set up two-step sign-in
        </FilledButton>
      )}
    </section>
  );
}
