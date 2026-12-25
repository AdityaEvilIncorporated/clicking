import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { Field, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  addDaysToIsoDate,
  formatShortDueDate,
  IdParamSchema,
  todayIstDate,
  type ReminderQueueItem,
} from '../api/schemas';
import { createReminderItem, fetchReminderQueue } from './api-client';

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

/** Lazy-loaded `patient.profile.tab` slot for followup-reminders. */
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
  const [pickedDate, setPickedDate] = useState<string | null>(null);
  const [startDate, setStartDate] = useState<string>(() => addDaysToIsoDate(todayIstDate(), 7));
  const dueDate = pickedDate ?? startDate;
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!patientId) return;
    try {
      const res = await fetchReminderQueue('all', {
        patientId,
        ...(fetcher ? { fetcher } : {}),
      });
      setItems(res.items);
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
        { patient_id: patientId, due_date: dueDate, language: 'en', channel: 'wa_me' },
        fetcher,
      );
      setItems((prev) => [item, ...prev]);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      data-followup-patient-tab-slot=""
      aria-label="Follow-up reminders"
      className="flex min-w-0 flex-col gap-1 font-soma text-soma-md text-soma-ink print:hidden"
    >
      <h3 className="text-soma-h2 font-semibold">Follow-ups</h3>
      {patientId && (
        <div className="flex flex-wrap items-end gap-x-6">
          <Field
            label="Next follow-up"
            type="date"
            value={dueDate}
            onChange={(e) => setPickedDate(e.target.value)}
            className="w-40"
          />
          <WordAction busy={saving} busyLabel="Saving" onClick={() => void handleSchedule()}>
            Add follow-up
          </WordAction>
        </div>
      )}
      {failed && (
        <p role="alert" className="font-semibold text-soma-red">
          The follow-up was not saved. Try again.
        </p>
      )}

      {items.length === 0 ? (
        <p className="text-soma-muted">No follow-ups planned.</p>
      ) : (
        <ul className="tabular-nums">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-4 border-b border-soma-row py-2"
            >
              <span>{formatShortDueDate(item.due_date, item.language)}</span>
              <span className="text-soma-muted">{STATUS_WORDS[item.status]}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
