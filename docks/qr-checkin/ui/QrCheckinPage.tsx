import { useDock } from '@clinic-os/dock-sdk/react';
import { loadDevanagariFont } from '@clinic-os/ui';
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { fetchQrSubmissions, type QrSubmissionItem } from './api-client';
import { CheckinActions, CheckinCard } from './CheckinCard';
import { loadCheckinLink, type CheckinLinkState } from './checkin-link';
import { Poster } from './Poster';
import { SubmissionList } from './SubmissionList';

const REFRESH_MS = 15_000;

export default function QrCheckinPage() {
  const frontDesk = useDock('reception-queue').enabled;
  const [link, setLink] = useState<CheckinLinkState>({ status: 'loading' });
  const [submissions, setSubmissions] = useState<QrSubmissionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  /** The server said this person (a doctor) doesn't do front desk work. */
  const [frontDeskOnly, setFrontDeskOnly] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setSubmissions(await fetchQrSubmissions());
      setLoadFailed(false);
    } catch (err) {
      setFrontDeskOnly(err instanceof Error && err.message === 'front_desk_only');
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
    if (frontDeskOnly) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh, frontDeskOnly]);

  if (frontDeskOnly) {
    return (
      <section
        data-dock-page="qr-checkin"
        className="flex-1 bg-white p-5 font-soma text-soma-md text-soma-ink"
      >
        <p className="text-soma-lg">The front desk confirms patients who check in by QR.</p>
        <a
          href="/consult"
          className="inline-flex min-h-[44px] items-center font-semibold text-soma-pen underline-offset-4 hover:underline"
        >
          Back to the consultation
        </a>
      </section>
    );
  }

  return (
    <section
      data-dock-page="qr-checkin"
      className="flex flex-1 flex-col font-soma text-soma-md text-soma-ink"
    >
      <header className="flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="min-w-0">
          <h1 className="font-soma-head text-soma-title">Self check-in by QR</h1>
          <p className="text-soma-muted">
            Walk-in patients scan the desk QR and type their details. Confirm who they are here to
            add them to the queue.
          </p>
        </div>
        <CheckinActions link={link} />
      </header>

      <div className="flex flex-1 flex-col lg:flex-row">
        <CheckinCard link={link} onRetry={() => void loadLink()} />

        <SubmissionList
          submissions={submissions}
          loading={loading}
          loadFailed={loadFailed}
          onChanged={refresh}
          frontDesk={frontDesk}
        />
      </div>

      {link.status === 'ready' &&
        createPortal(<Poster url={link.url} clinicName={link.clinicName} />, document.body)}
    </section>
  );
}
