import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { LongList, MessageLine, SkeletonRows, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useState } from 'react';
import { getReminderCopy, type ReminderQueueItem } from '../api/schemas';
import { dispatchReminderItem, fetchReminderQueue, FollowupApiError } from './api-client';

/** "Due today", "2 days late". Dates are plain calendar days, so no time zone is involved. */
export function dueWords(dueDate: string, today: string): string {
  const late = Math.round((Date.parse(today) - Date.parse(dueDate)) / 86_400_000);
  if (late <= 0) return 'Due today';
  return late === 1 ? '1 day late' : `${late} days late`;
}

/**
 * `reception.side-panel`: the follow-ups that are due. The front desk page counts them in its tab
 * (`countOnly`, which draws nothing) and shows this list when the tab is opened. A queue row fills
 * the same slot for one visit, and follow-ups have nothing to add there.
 */
export default function ReceptionSidePanelSlot(props: DockSlotProps = {}) {
  if (props.encounterId !== undefined) return null;
  return (
    <DueFollowUps
      countOnly={props.countOnly === true}
      {...(typeof props.onDueCount === 'function'
        ? { onDueCount: props.onDueCount as (count: number) => void }
        : {})}
    />
  );
}

function DueFollowUps({
  countOnly,
  onDueCount,
}: {
  countOnly: boolean;
  onDueCount?: (count: number) => void;
}) {
  const [due, setDue] = useState<{ items: ReminderQueueItem[]; today: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [queued, setQueued] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await fetchReminderQueue('due');
      setDue({ items: res.items, today: res.today });
      onDueCount?.(res.counts.due);
    } catch {
      setFailed(true);
    }
  }, [onDueCount]);
  useEffect(() => void load(), [load]);

  // The same two ways as on the Follow-ups page: with consent the clinic's own setting decides how
  // it goes, without it staff may only open WhatsApp and send by hand.
  const send = async (item: ReminderQueueItem) => {
    setBusyId(item.id);
    setProblem(null);
    setQueued(false);
    try {
      const res = await dispatchReminderItem(item.id, {
        mode: item.consent_granted ? 'auto' : 'wa_me',
        language: item.language,
      });
      setQueued(res.channel === 'meta_cloud');
      if (res.wa_me_url) window.open(res.wa_me_url, '_blank', 'noopener,noreferrer');
      await load();
    } catch (err) {
      const code = err instanceof FollowupApiError ? err.code : '';
      const copy = getReminderCopy('en');
      setProblem(
        code === 'whatsapp_opted_out'
          ? copy.optedOut
          : code === 'whatsapp_consent_required'
            ? copy.noConsentNote
            : 'The reminder was not sent. Try again.',
      );
    } finally {
      setBusyId(null);
    }
  };

  if (countOnly) return null;
  return (
    <div
      data-followup-reception-slot=""
      className="flex flex-col gap-2 font-soma text-soma-md text-soma-ink"
    >
      {problem && <MessageLine tone="danger" lead={problem} />}
      {queued && <MessageLine lead={getReminderCopy('en').queued} />}
      {failed ? (
        <MessageLine tone="danger" lead="The follow-ups did not load.">
          <WordAction onClick={() => void load()}>Try again</WordAction>
        </MessageLine>
      ) : !due ? (
        <SkeletonRows rows={3} label="Loading follow-ups" />
      ) : due.items.length === 0 ? (
        <p className="px-4 py-3 text-soma-lg text-soma-muted">No follow-ups due today.</p>
      ) : (
        <LongList
          label="Follow-ups due"
          items={due.items}
          itemKey={(item) => item.id}
          renderItem={(item) => (
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-6 py-2">
              <div className="min-w-0 flex-1 basis-40">
                <p className="break-words text-soma-lg font-semibold">{item.patient_name}</p>
                <p className="text-soma-sm text-soma-muted">
                  {dueWords(item.due_date, due.today)}
                  {item.consent_granted ? '' : ' · No WhatsApp consent, send by hand only'}
                </p>
              </div>
              <WordAction busy={busyId === item.id} onClick={() => void send(item)}>
                Send reminder
              </WordAction>
            </div>
          )}
        />
      )}
    </div>
  );
}
