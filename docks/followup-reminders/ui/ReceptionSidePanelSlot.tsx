import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { LongList, MessageLine, SkeletonRows, WordAction, whatsAppTab } from '@clinic-os/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  addDaysToIsoDate,
  daysOverdue,
  getReminderCopy,
  type ReminderQueueItem,
} from '../api/schemas';
import {
  dispatchReminderItem,
  fetchReminderQueue,
  FollowupApiError,
  updateReminderItem,
} from './api-client';

/** "Due today", "2 days late". Dates are plain calendar days, so no time zone is involved. */
export function dueWords(dueDate: string, today: string): string {
  const late = daysOverdue(dueDate, today);
  if (late <= 0) return 'Due today';
  return late === 1 ? '1 day late' : `${late} days late`;
}

/**
 * `reception.side-panel`: the follow-ups that are due or overdue. The front desk page counts them
 * in its tab (`countOnly`, which draws nothing) and shows this list when the tab is opened. A queue
 * row fills the same slot for one visit, and follow-ups have nothing to add there.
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
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const onDueCountRef = useRef(onDueCount);
  onDueCountRef.current = onDueCount;
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = (loadSeq.current += 1);
    setFailed(false);
    try {
      const [dueRes, overdueRes] = await Promise.all([
        fetchReminderQueue('due'),
        fetchReminderQueue('overdue'),
      ]);
      if (seq !== loadSeq.current) return;
      const seen = new Set<string>();
      const combined: ReminderQueueItem[] = [];
      for (const item of [...overdueRes.items, ...dueRes.items]) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        combined.push(item);
      }
      setDue({ items: combined, today: dueRes.today });
      onDueCountRef.current?.(combined.length);
    } catch {
      if (seq !== loadSeq.current) return;
      setFailed(true);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const send = async (item: ReminderQueueItem) => {
    setBusyId(item.id);
    setProblem(null);
    setNotice(null);
    const chat = whatsAppTab();
    try {
      const mode = item.status === 'pending' && item.consent_granted ? 'auto' : 'wa_me';
      const res = await dispatchReminderItem(item.id, { mode, language: item.language });
      if (res.channel === 'meta_cloud') setNotice(getReminderCopy('en').queued);
      if (res.wa_me_url) chat.open(res.wa_me_url);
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
      chat.close();
      setBusyId(null);
    }
  };

  const patch = async (
    item: ReminderQueueItem,
    input: Parameters<typeof updateReminderItem>[1],
    doneText: string,
  ) => {
    setBusyId(item.id);
    setProblem(null);
    setNotice(null);
    try {
      await updateReminderItem(item.id, input);
      setNotice(doneText);
      await load();
    } catch {
      setProblem('The follow-up was not updated. Try again.');
    } finally {
      setBusyId(null);
    }
  };

  if (countOnly) return null;
  const copy = getReminderCopy('en');
  return (
    <div
      data-followup-reception-slot=""
      className="flex flex-col gap-2 font-soma text-soma-md text-soma-ink"
    >
      {problem && <MessageLine tone="danger" lead={problem} />}
      {notice && <MessageLine lead={notice} />}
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
          renderItem={(item) => {
            const busy = busyId === item.id;
            const attempts = item.contact_attempts ?? 0;
            const late = daysOverdue(item.due_date, due.today) > 0;
            const meta = [
              dueWords(item.due_date, due.today),
              item.reason ?? '',
              attempts > 0 ? copy.attempts(attempts) : '',
              item.last_outcome ? copy.outcomes[item.last_outcome] : '',
              item.consent_granted ? '' : 'No WhatsApp consent, send by hand only',
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-6 gap-y-1 py-2">
                <div className="min-w-0 flex-1 basis-40">
                  <a
                    href={`/patients/${encodeURIComponent(item.patient_id)}`}
                    className="break-words text-soma-lg font-semibold text-soma-pen underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-soma-pen"
                  >
                    {item.patient_name}
                  </a>
                  <p className={`text-soma-sm ${late ? 'text-soma-red' : 'text-soma-muted'}`}>
                    {meta}
                  </p>
                </div>
                <div className="flex flex-wrap gap-x-4">
                  <WordAction busy={busy} onClick={() => void send(item)}>
                    {item.status === 'sent' ? 'Send again' : 'Send reminder'}
                  </WordAction>
                  <WordAction
                    disabled={busy}
                    onClick={() => void patch(item, { outcome: 'no_answer' }, copy.outcomeSaved)}
                  >
                    No answer
                  </WordAction>
                  <WordAction
                    disabled={busy}
                    onClick={() => void patch(item, { status: 'completed' }, 'Marked as done.')}
                  >
                    Mark done
                  </WordAction>
                  <WordAction
                    disabled={busy}
                    onClick={() =>
                      void patch(
                        item,
                        { due_date: addDaysToIsoDate(due.today, 7) },
                        'Rescheduled +7 days.',
                      )
                    }
                  >
                    +7d
                  </WordAction>
                </div>
              </div>
            );
          }}
        />
      )}
    </div>
  );
}
