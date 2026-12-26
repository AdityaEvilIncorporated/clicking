import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { Field, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  addDaysToIsoDate,
  daysOverdue,
  formatShortDueDate,
  getReminderCopy,
  IdParamSchema,
  todayIstDate,
  type ReminderQueueItem,
} from '../api/schemas';
import {
  createReminderItem,
  dispatchReminderItem,
  fetchReminderQueue,
  updateReminderItem,
} from './api-client';

function resolvePatientIdFromUrl(): string {
  if (typeof window === 'undefined') return '';
  const match = /^\/patients\/([0-9a-fA-F-]{36})/.exec(window.location.pathname);
  if (!match?.[1]) return '';
  const parsed = IdParamSchema.safeParse(match[1]);
  return parsed.success ? parsed.data : '';
}

const STATUS_WORDS: Record<ReminderQueueItem['status'], string> = {
  pending: 'Planned',
  sent: 'Sent',
  completed: 'Done',
  dismissed: 'Skipped',
};

const QUICK_DAYS = [7, 14, 30] as const;

/** Lazy-loaded `patient.profile.tab` slot for followup-reminders with full tracking & actions. */
export default function PatientProfileTabSlot(props: DockSlotProps = {}) {
  const propPatientId =
    typeof props.patientId === 'string' && IdParamSchema.safeParse(props.patientId).success
      ? props.patientId
      : '';
  const fetcher = typeof props.fetcher === 'function' ? (props.fetcher as typeof fetch) : undefined;
  const skipInitialFetch = props.skipInitialFetch === true;
  const initialItems = Array.isArray(props.initialItems)
    ? (props.initialItems as ReminderQueueItem[])
    : undefined;

  const [urlPatientId] = useState<string>(() => resolvePatientIdFromUrl());
  const patientId = propPatientId || urlPatientId;
  const [items, setItems] = useState<ReminderQueueItem[]>(initialItems ?? []);
  const [today, setToday] = useState<string>(() => todayIstDate());
  const [pickedDate, setPickedDate] = useState<string | null>(null);
  const [startDate, setStartDate] = useState<string>(() => addDaysToIsoDate(todayIstDate(), 7));
  const [reason, setReason] = useState('');
  const [rescheduleDrafts, setRescheduleDrafts] = useState<Record<string, string>>({});
  const dueDate = pickedDate ?? startDate;
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!patientId) return;
    try {
      const res = await fetchReminderQueue('all', {
        patientId,
        ...(fetcher ? { fetcher } : {}),
      });
      setItems(res.items);
      setToday(res.today);
      if (res.default_due_date) setStartDate(res.default_due_date);
    } catch {
      // Quiet inside profile tab.
    }
  }, [fetcher, patientId]);

  useEffect(() => {
    if (skipInitialFetch || initialItems !== undefined || !patientId) return;
    void load();
  }, [initialItems, load, patientId, skipInitialFetch]);

  const handleSchedule = async () => {
    if (!patientId) return;
    setSaving(true);
    setFailed(false);
    try {
      const item = await createReminderItem(
        {
          patient_id: patientId,
          due_date: dueDate,
          language: 'en',
          channel: 'wa_me',
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
        fetcher,
      );
      setItems((prev) => [item, ...prev]);
      setReason('');
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const handleDispatch = async (item: ReminderQueueItem) => {
    setBusyId(item.id);
    setFailed(false);
    try {
      const mode = item.status === 'pending' && item.consent_granted ? 'auto' : 'wa_me';
      const res = await dispatchReminderItem(item.id, { mode, language: item.language }, fetcher);
      if (res.wa_me_url && typeof window !== 'undefined') {
        window.open(res.wa_me_url, '_blank', 'noopener,noreferrer');
      }
      setItems((prev) => prev.map((x) => (x.id === item.id ? res.item : x)));
    } catch {
      setFailed(true);
    } finally {
      setBusyId(null);
    }
  };

  const handlePatch = async (
    item: ReminderQueueItem,
    patch: Parameters<typeof updateReminderItem>[1],
  ) => {
    setBusyId(item.id);
    setFailed(false);
    try {
      const updated = await updateReminderItem(item.id, patch, fetcher);
      setItems((prev) => prev.map((x) => (x.id === item.id ? updated : x)));
      if (patch.due_date !== undefined) {
        setRescheduleDrafts((prev) =>
          Object.fromEntries(Object.entries(prev).filter(([k]) => k !== item.id)),
        );
      }
    } catch {
      setFailed(true);
    } finally {
      setBusyId(null);
    }
  };

  const returnedCount = items.filter((i) => Boolean(i.returned_at)).length;
  const trackedCount = items.filter((i) => i.status !== 'dismissed').length;
  const overdueItem = items.find(
    (i) => (i.status === 'pending' || i.status === 'sent') && daysOverdue(i.due_date, today) > 0,
  );
  const copy = getReminderCopy('en');

  return (
    <section
      data-followup-patient-tab-slot=""
      aria-label="Follow-up reminders"
      className="flex min-w-0 flex-col gap-2 font-soma text-soma-md text-soma-ink print:hidden"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-soma-h2 font-semibold">Follow-ups</h3>
        {trackedCount > 0 && (
          <span className="text-soma-sm text-soma-muted tabular-nums">
            {`Returned ${returnedCount} of ${trackedCount}`}
            {overdueItem ? (
              <span className="ml-2 font-semibold text-soma-red">
                {copy.daysLate(daysOverdue(overdueItem.due_date, today))}
              </span>
            ) : null}
          </span>
        )}
      </div>

      {patientId && (
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2 bg-soma-wash p-3">
          <Field
            label="Next follow-up"
            type="date"
            value={dueDate}
            onChange={(e) => setPickedDate(e.target.value)}
            className="w-40"
          />
          <div className="flex gap-x-3">
            {QUICK_DAYS.map((days) => (
              <WordAction key={days} onClick={() => setPickedDate(addDaysToIsoDate(today, days))}>
                {`+${days}d`}
              </WordAction>
            ))}
          </div>
          <Field
            label="Reason / note"
            placeholder="Optional, staff only"
            maxLength={160}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="flex-[1_1_12rem]"
          />
          <WordAction busy={saving} busyLabel="Saving" onClick={() => void handleSchedule()}>
            Add follow-up
          </WordAction>
        </div>
      )}
      {failed && (
        <p role="alert" className="font-semibold text-soma-red">
          The follow-up could not be updated. Try again.
        </p>
      )}

      {items.length === 0 ? (
        <p className="text-soma-muted">No follow-ups planned.</p>
      ) : (
        <ul className="tabular-nums">
          {items.map((item) => {
            const isOpen = item.status === 'pending' || item.status === 'sent';
            const late = isOpen ? daysOverdue(item.due_date, today) : 0;
            const attempts = item.contact_attempts ?? 0;
            const draftDate = rescheduleDrafts[item.id] ?? item.due_date;
            const returnedDate = item.returned_at ? item.returned_at.slice(0, 10) : null;
            const statusText = returnedDate
              ? copy.returnedOn(formatShortDueDate(returnedDate, 'en'))
              : STATUS_WORDS[item.status];
            return (
              <li key={item.id} className="flex flex-col gap-1 border-b border-soma-row py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className={late > 0 ? 'font-semibold text-soma-red' : 'font-semibold'}>
                    {formatShortDueDate(item.due_date, 'en')}
                    {late > 0 ? ` · ${copy.daysLate(late)}` : ''}
                  </span>
                  <span
                    className={
                      returnedDate
                        ? 'text-soma-sm font-semibold text-soma-pen'
                        : 'text-soma-sm text-soma-muted'
                    }
                  >
                    {statusText}
                  </span>
                </div>
                {(item.reason || attempts > 0 || item.last_outcome) && (
                  <p className="text-soma-sm text-soma-muted">
                    {[
                      item.reason ?? '',
                      attempts > 0 ? copy.attempts(attempts) : '',
                      item.last_outcome ? copy.outcomes[item.last_outcome] : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
                {isOpen && (
                  <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
                    <WordAction
                      disabled={busyId === item.id}
                      onClick={() => void handleDispatch(item)}
                    >
                      {item.status === 'sent' ? 'Send again' : 'Send reminder'}
                    </WordAction>
                    <WordAction
                      disabled={busyId === item.id}
                      onClick={() => void handlePatch(item, { status: 'completed' })}
                    >
                      Mark done
                    </WordAction>
                    <WordAction
                      disabled={busyId === item.id}
                      onClick={() => void handlePatch(item, { status: 'dismissed' })}
                    >
                      Skip
                    </WordAction>
                    <Field
                      label="Reschedule"
                      type="date"
                      value={draftDate}
                      onChange={(e) =>
                        setRescheduleDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      className="w-36"
                    />
                    {Boolean(draftDate) && draftDate !== item.due_date && (
                      <WordAction
                        disabled={busyId === item.id}
                        onClick={() => void handlePatch(item, { due_date: draftDate })}
                      >
                        Save
                      </WordAction>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
