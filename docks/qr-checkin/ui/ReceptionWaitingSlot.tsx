import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { useCallback, useEffect, useState } from 'react';
import { fetchQrSubmissions, type QrSubmissionItem } from './api-client';
import { UnverifiedRows } from './SubmissionList';

const REFRESH_MS = 15_000;

/** `reception.waiting`: QR check-ins nobody has confirmed, matched or created at the front desk. */
export default function ReceptionWaitingSlot(props: DockSlotProps) {
  const onQueued =
    typeof props.onQueued === 'function'
      ? (props.onQueued as (encounterId?: string) => void)
      : undefined;
  const [items, setItems] = useState<QrSubmissionItem[]>([]);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const all = await fetchQrSubmissions();
      setItems(all.filter((s) => s.status === 'unverified'));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  if (items.length === 0 && !failed && !notice) return null;

  return (
    <section aria-label="QR check-ins">
      {items.length > 0 && (
        <h2 className="text-soma-h2">
          Checked in by QR, to confirm <span className="tabular-nums">({items.length})</span>
        </h2>
      )}
      {notice && (
        <p role="status" className="py-2 font-semibold">
          {notice}
        </p>
      )}
      {failed && (
        <p role="alert" className="py-2 text-soma-red">
          Could not load QR check-ins. Trying again shortly.
        </p>
      )}
      <UnverifiedRows
        items={items}
        onDone={async (message, encounterId) => {
          setNotice(message);
          await refresh();
          onQueued?.(encounterId);
        }}
      />
    </section>
  );
}
