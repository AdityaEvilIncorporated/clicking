import { useEffect, useState } from 'react';
import {
  FilledButton,
  Frame,
  MessageLine,
  OfflineMessage,
  SkeletonRows,
  WordAction,
} from '@clinic-os/ui';
import { clinicMenu } from '../lib/clinic-menu';
import { authClient, fetchClinicBootstrap, type ClinicBootstrapDto } from '../lib/auth-client';

export interface ReceptionPageProps {
  onNavigate?: (path: string) => void;
  /** Goes to another page without leaving this one in the browser's history. */
  onReplace?: (path: string) => void;
  /** Optional preloaded state for isolated tests. */
  initialState?: ClinicBootstrapDto;
  /** The clinic's switched-on features. */
  enabledDocks?: readonly string[];
}

export function ReceptionPage({
  onNavigate,
  onReplace,
  initialState,
  enabledDocks,
}: ReceptionPageProps) {
  // Nothing of a feature is offered until the clinic is known to have it.
  const has = (dockId: string) => enabledDocks?.includes(dockId) ?? false;
  const [data, setData] = useState<ClinicBootstrapDto | null>(initialState ?? null);
  const [loading, setLoading] = useState<boolean>(!initialState);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const role = data?.role ?? null;
  const base = clinicMenu(role);
  const menu = has('appointments')
    ? [
        ...base.slice(0, -1),
        { id: 'appointments', label: 'Appointments', href: '/appointments' },
        ...base.slice(-1),
      ]
    : base;
  // The front desk works on the queue page, so this address opens it.
  const opensQueue = role !== null && role !== 'doctor' && has('reception-queue');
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

  useEffect(() => {
    if (opensQueue) onReplace?.('/reception-queue');
  }, [opensQueue, onReplace]);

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

  return (
    <Frame
      items={menu}
      current="reception"
      menuLabel="Primary clinic navigation"
      {...(data?.clinic?.name ? { clinicName: data.clinic.name } : {})}
      onNavigate={navigate}
    >
      <OfflineMessage offline={isOffline} />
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
          <WordAction
            onClick={() => {
              void authClient.signOut().finally(() => navigate('/login'));
            }}
          >
            Sign out
          </WordAction>
        </div>

        {loading ? (
          <SkeletonRows rows={3} label="Loading the front desk" />
        ) : (
          <div className="flex flex-col items-start gap-3">
            <p className="text-soma-lg">
              {waiting === 0 ? 'No patients waiting' : `${waiting} in the queue`}
            </p>
            {has('reception-queue') && (
              <FilledButton onClick={() => navigate('/reception-queue')}>
                {data?.role === 'doctor' ? 'Open the queue' : 'Open the front desk'}
              </FilledButton>
            )}
          </div>
        )}
      </main>
    </Frame>
  );
}
