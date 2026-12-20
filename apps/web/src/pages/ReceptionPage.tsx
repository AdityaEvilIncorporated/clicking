import {
  AlertCircle,
  Calendar,
  ClipboardList,
  LogOut,
  Settings,
  ShieldCheck,
  Stethoscope,
  Users,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  ClinicalToast,
  EmptyQueueState,
  OfflineHairlineBar,
  QueueSkeleton,
  cn,
} from '@clinic-os/ui';
import {
  authClient,
  fetchClinicBootstrap,
  type ClinicBootstrapDto,
} from '../lib/auth-client';

export interface ReceptionPageProps {
  onNavigate?: (path: string) => void;
  /** Optional preloaded state for isolated tests. */
  initialState?: ClinicBootstrapDto;
}

export function ReceptionPage({ onNavigate, initialState }: ReceptionPageProps) {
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
    <div className="min-h-screen bg-light-background text-light-on-background font-body flex flex-col">
      <OfflineHairlineBar offline={isOffline} />

      {/* Whisper-quiet 48px Top Bar */}
      <header className="h-[48px] bg-light-surface border-b border-light-outline-variant px-gutter-lg flex items-center justify-between">
        <div className="flex items-center gap-gutter-md">
          <div className="w-6 h-6 rounded bg-light-primary text-light-on-primary flex items-center justify-center font-headline text-label-sm">
            C
          </div>
          <span className="font-title text-title-md text-light-on-surface">
            {data?.clinic?.name ?? 'Clinic OS'}
          </span>
          {data?.role && (
            <span className="font-body text-body-sm text-light-on-surface-variant capitalize">
              · {data.role}
            </span>
          )}
        </div>

        <div className="flex items-center gap-gutter-sm">
          <button
            type="button"
            onClick={() => setShow2faPanel((v) => !v)}
            className="px-gutter-sm py-1 rounded-md border border-light-outline-variant hover:bg-light-surface-container font-label text-label-sm text-light-on-surface-variant inline-flex items-center gap-1.5"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-clinical-teal" aria-hidden="true" />
            2FA Security
          </button>
          <button
            type="button"
            onClick={() => {
              void authClient.signOut().finally(() => navigate('/login'));
            }}
            className="px-gutter-sm py-1 rounded-md hover:bg-light-surface-container font-label text-label-sm text-light-on-surface-variant inline-flex items-center gap-1"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            Sign out
          </button>
        </div>
      </header>

      <div className="flex-1 flex">
        {/* Thin 56px left icon rail (FRONTEND-DESIGN-SPEC A2/A3) */}
        <aside
          aria-label="Primary clinic navigation"
          className="w-[56px] bg-light-surface border-r border-light-outline-variant py-gutter-md flex flex-col items-center gap-gutter-sm"
        >
          {(
            [
              ['Front Desk', ClipboardList, '/reception', true],
              ['Consult', Stethoscope, '/consult', false],
              ['Patients', Users, '/patients', false],
              ['Appointments', Calendar, '/appointments', false],
              ['Settings', Settings, '/settings', false],
            ] as const
          ).map(([label, Icon, path, active]) => (
            <button
              key={label}
              type="button"
              title={label}
              aria-label={label}
              onClick={() => navigate(path)}
              className={cn(
                'w-10 h-10 rounded-lg flex items-center justify-center transition-colors duration-state-change',
                active
                  ? 'bg-light-primary-container text-light-on-primary-container'
                  : 'text-light-on-surface-variant hover:bg-light-surface-container',
              )}
            >
              <Icon className="w-4 h-4" aria-hidden="true" />
            </button>
          ))}
        </aside>

        {/* Main Front Desk Surface */}
        <main className="flex-1 p-gutter-xl max-w-5xl mx-auto w-full flex flex-col gap-gutter-lg">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="font-headline text-headline-md text-light-on-surface">
                Front Desk
              </h1>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {data?.clinic?.city ? `${data.clinic.city} · ` : ''}
                Ready for walk-ins and token check-in
              </p>
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg bg-safety-red-bg text-on-safety-red-bg border border-safety-red/20 px-gutter-lg py-gutter-md flex items-center justify-between gap-gutter-md text-body-sm"
            >
              <div className="flex items-center gap-gutter-sm">
                <AlertCircle className="w-4 h-4 shrink-0 text-safety-red" aria-hidden="true" />
                <span>{errorMsg}</span>
              </div>
              <button
                type="button"
                onClick={() => void loadBootstrap()}
                className="font-label text-label-sm underline shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {show2faPanel && (
            <section className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-md shadow-card anim-surface-enter">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-title text-title-md text-light-on-surface">
                    Owner & Admin TOTP 2FA
                  </h2>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    Protect clinic settings and administrative actions with an authenticator app.
                  </p>
                </div>
                {!totpUri && (
                  <button
                    type="button"
                    disabled={twoFaBusy}
                    onClick={() => void handleEnableTotp()}
                    className="min-h-[40px] px-gutter-lg rounded-lg bg-clinical-teal text-light-on-primary font-label text-label-sm"
                  >
                    {twoFaBusy ? 'Preparing…' : 'Set up TOTP 2FA'}
                  </button>
                )}
              </div>

              {totpUri && (
                <div className="border-t border-light-outline-variant pt-gutter-md flex flex-col gap-gutter-md">
                  <p className="font-body text-body-sm text-light-on-surface">
                    Add this setup URI to your authenticator app, then enter the 6-digit code:
                  </p>
                  <code className="p-gutter-sm rounded bg-light-surface-container font-mono text-mono-sm break-all">
                    {totpUri}
                  </code>
                  {backupCodes.length > 0 && (
                    <p className="font-mono text-mono-sm text-light-on-surface-variant">
                      Backup codes: {backupCodes.slice(0, 4).join(' · ')}
                    </p>
                  )}
                  <div className="flex items-center gap-gutter-sm">
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value)}
                      placeholder="123456"
                      className="min-h-[40px] w-36 px-gutter-md rounded-lg border border-light-outline-variant font-mono text-mono-sm tabular-nums"
                    />
                    <button
                      type="button"
                      disabled={twoFaBusy}
                      onClick={() => void handleVerifyTotp()}
                      className="min-h-[40px] px-gutter-lg rounded-lg bg-clinical-teal text-light-on-primary font-label text-label-sm"
                    >
                      Verify TOTP
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {loading ? (
            <QueueSkeleton rows={3} />
          ) : (
            <EmptyQueueState
              title="No patients waiting"
              shortcutKey="N"
              guidancePrefix="Press"
              guidanceSuffix="to check in a walk-in patient."
            />
          )}
        </main>
      </div>

      <ClinicalToast
        visible={Boolean(toastMsg)}
        message={toastMsg ?? ''}
        onDismiss={() => setToastMsg(null)}
      />
    </div>
  );
}
