import { useEffect, useState } from 'react';
import {
  Field,
  FilledButton,
  Frame,
  MessageLine,
  OfflineMessage,
  SkeletonRows,
  WordAction,
} from '@clinic-os/ui';
import { authClient, fetchClinicBootstrap, type ClinicBootstrapDto } from '../lib/auth-client';

export interface ReceptionPageProps {
  onNavigate?: (path: string) => void;
  /** Optional preloaded state for isolated tests. */
  initialState?: ClinicBootstrapDto;
  /** The clinic's switched-on features. */
  enabledDocks?: readonly string[];
}

const MENU = [
  { id: 'reception', label: 'Front desk', href: '/reception' },
  { id: 'consult', label: 'Consultation', href: '/consult' },
  { id: 'patients', label: 'Patients', href: '/patients' },
  { id: 'appointments', label: 'Appointments', href: '/appointments' },
  { id: 'settings', label: 'Settings', href: '/settings' },
];

export function ReceptionPage({ onNavigate, initialState, enabledDocks }: ReceptionPageProps) {
  // Nothing of a feature is offered until the clinic is known to have it.
  const has = (dockId: string) => enabledDocks?.includes(dockId) ?? false;
  const menu = MENU.filter((item) => item.id !== 'appointments' || has('appointments'));
  const [data, setData] = useState<ClinicBootstrapDto | null>(initialState ?? null);
  const [loading, setLoading] = useState<boolean>(!initialState);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [show2faPanel, setShow2faPanel] = useState(false);
  const [totpUri, setTotpUri] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [totpCode, setTotpCode] = useState('');
  const [twoFaBusy, setTwoFaBusy] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const waiting = data?.queueCount ?? 0;

  const navigate = (path: string) => {
    if (onNavigate) {
      onNavigate(path);
      return;
    }
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  };

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const loadBootstrap = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetchClinicBootstrap();
      setData(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load clinic workspace');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialState) return;
    void loadBootstrap();
  }, [initialState]);

  const handleEnableTotp = async () => {
    setErrorMsg(null);
    setTwoFaBusy(true);
    try {
      const res = await authClient.twoFactor.enable({ password: '' });
      if (res.error) {
        setErrorMsg(res.error.message ?? 'Could not initialize TOTP 2FA.');
        return;
      }
      const payload = res.data as { totpURI?: string; backupCodes?: string[] } | null;
      setTotpUri(payload?.totpURI ?? null);
      setBackupCodes(payload?.backupCodes ?? []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not initialize TOTP 2FA.');
    } finally {
      setTwoFaBusy(false);
    }
  };

  const handleVerifyTotp = async () => {
    setErrorMsg(null);
    setTwoFaBusy(true);
    try {
      const res = await authClient.twoFactor.verifyTotp({ code: totpCode.trim() });
      if (res.error) {
        setErrorMsg(res.error.message ?? 'Invalid 6-digit authenticator code.');
        return;
      }
      setShow2faPanel(false);
      setTotpUri(null);
      setTotpCode('');
      setToastMsg('Admin TOTP 2FA enabled');
      setTimeout(() => setToastMsg(null), 3200);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setTwoFaBusy(false);
    }
  };

  return (
    <Frame
      items={menu}
      current="reception"
      menuLabel="Primary clinic navigation"
      {...(data?.clinic?.name ? { clinicName: data.clinic.name } : {})}
      onNavigate={navigate}
    >
      <OfflineMessage offline={isOffline} />
      {toastMsg && <MessageLine lead={toastMsg} />}
      {errorMsg && (
        <MessageLine tone="danger" lead="That did not work.">
          {errorMsg} <WordAction onClick={() => void loadBootstrap()}>Retry</WordAction>
        </MessageLine>
      )}

      <main className="flex w-full max-w-3xl flex-col gap-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-x-6">
          <div>
            <h1 className="font-soma-head text-soma-title">Front desk</h1>
            <p className="text-soma-muted">
              {[data?.clinic?.city, data?.role ? `Signed in as ${data.role}` : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <div className="flex gap-6">
            <WordAction aria-expanded={show2faPanel} onClick={() => setShow2faPanel((v) => !v)}>
              2FA Security
            </WordAction>
            <WordAction
              onClick={() => {
                void authClient.signOut().finally(() => navigate('/login'));
              }}
            >
              Sign out
            </WordAction>
          </div>
        </div>

        {show2faPanel && (
          <section className="soma-in flex flex-col gap-3 bg-soma-wash p-5">
            <h2 className="text-soma-h2">Owner and admin sign-in code (2FA)</h2>
            <p className="text-soma-muted">
              Protect clinic settings and administrative actions with an authenticator app.
            </p>
            {!totpUri && (
              <FilledButton
                busy={twoFaBusy}
                busyLabel="Preparing"
                onClick={() => void handleEnableTotp()}
                className="self-start"
              >
                Set up TOTP 2FA
              </FilledButton>
            )}

            {totpUri && (
              <>
                <p>Add this setup URI to your authenticator app, then enter the 6-digit code:</p>
                <code className="break-all">{totpUri}</code>
                {backupCodes.length > 0 && (
                  <p className="text-soma-muted">
                    Backup codes: {backupCodes.slice(0, 4).join(' · ')}
                  </p>
                )}
                <div className="flex flex-wrap items-end gap-6">
                  <Field
                    label="6-digit code"
                    inputMode="numeric"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    className="w-36"
                  />
                  <FilledButton busy={twoFaBusy} onClick={() => void handleVerifyTotp()}>
                    Verify TOTP
                  </FilledButton>
                </div>
              </>
            )}
          </section>
        )}

        {loading ? (
          <SkeletonRows rows={3} label="Loading the front desk" />
        ) : (
          <div className="flex flex-col items-start gap-3">
            <p className="text-soma-lg">
              {waiting === 0 ? 'No patients waiting' : `${waiting} in the queue`}
            </p>
            {has('reception-queue') && (
              <FilledButton onClick={() => navigate('/reception-queue')}>
                Open the front desk
              </FilledButton>
            )}
          </div>
        )}
      </main>
    </Frame>
  );
}
