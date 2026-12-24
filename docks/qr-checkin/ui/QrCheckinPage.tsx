import { loadDevanagariFont } from '@clinic-os/ui';
import { QrCode } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { fetchQrSubmissions, type QrSubmissionItem } from './api-client';
import { CheckinActions, CheckinCard } from './CheckinCard';
import { loadCheckinLink, type CheckinLinkState } from './checkin-link';
import { Poster } from './Poster';
import { SubmissionList } from './SubmissionList';

const REFRESH_MS = 15_000;

export default function QrCheckinPage() {
  const [link, setLink] = useState<CheckinLinkState>({ status: 'loading' });
  const [submissions, setSubmissions] = useState<QrSubmissionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setSubmissions(await fetchQrSubmissions());
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadLink = useCallback(async () => {
    setLink({ status: 'loading' });
    const found = await loadCheckinLink();
    setLink(found ? { status: 'ready', ...found } : { status: 'failed' });
  }, []);

  useEffect(() => {
    void loadLink();
    // So the poster's Hindi line is ready before anyone prints.
    void loadDevanagariFont().catch(() => undefined);
  }, [loadLink]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  return (
    <section
      data-dock-page="qr-checkin"
      className="min-h-full bg-light-background text-light-on-background p-gutter-xl flex flex-col gap-gutter-xl"
    >
      <header className="flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant pb-gutter-lg">
        <div className="flex items-center gap-gutter-md">
          <div className="w-10 h-10 rounded-lg bg-light-primary-container text-light-on-primary-container flex items-center justify-center">
            <QrCode className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="font-headline text-headline-md text-light-on-surface">
              QR Self Check-In
            </h1>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Walk-in patients scan the desk QR and type their details. Confirm who they are here to
              add them to the queue.
            </p>
          </div>
        </div>
        <CheckinActions link={link} />
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-start">
        <CheckinCard link={link} onRetry={() => void loadLink()} />

        <SubmissionList
          submissions={submissions}
          loading={loading}
          loadFailed={loadFailed}
          onChanged={refresh}
        />
      </div>

      {link.status === 'ready' &&
        createPortal(<Poster url={link.url} clinicName={link.clinicName} />, document.body)}
    </section>
  );
}
