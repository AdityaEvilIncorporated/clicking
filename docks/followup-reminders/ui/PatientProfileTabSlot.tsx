import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { CalendarClock, Plus } from 'lucide-react';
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
    try {
      const item = await createReminderItem(
        { patient_id: patientId, due_date: dueDate, language: 'en', channel: 'wa_me' },
        fetcher,
      );
      setItems((prev) => [item, ...prev]);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      data-followup-patient-tab-slot=""
      aria-label="Follow-up reminders"
      className="border border-light-outline-variant rounded-lg p-gutter-md bg-light-surface flex flex-col gap-gutter-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
        <div className="flex items-center gap-gutter-xs">
          <CalendarClock className="w-4 h-4 text-clinical-teal" aria-hidden="true" />
          <h3 className="font-title text-title-md text-light-on-surface">Follow-up Reminders</h3>
        </div>
        {patientId && (
          <div className="flex items-center gap-gutter-xs">
            <input
              type="date"
              aria-label="Next follow-up date"
              value={dueDate}
              onChange={(e) => setPickedDate(e.target.value)}
              className="min-h-[32px] px-2 rounded border border-light-outline-variant bg-light-surface font-mono text-mono-sm tabular-nums"
            />
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSchedule()}
              className="min-h-[32px] px-gutter-sm rounded bg-clinical-teal text-white font-label text-label-sm inline-flex items-center gap-1 disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Schedule
            </button>
          </div>
        )}
      </div>

      {items.length === 0 ? (
        <p className="font-body text-body-sm text-light-on-surface-variant">
          No scheduled follow-up reminders.
        </p>
      ) : (
        <ul className="divide-y divide-light-outline-variant">
          {items.map((item) => (
            <li
              key={item.id}
              className="py-2 flex items-center justify-between gap-gutter-sm font-body text-body-sm"
            >
              <span className="font-mono text-mono-sm tabular-nums text-light-on-surface">
                {formatShortDueDate(item.due_date, item.language)}
              </span>
              <span className="capitalize text-light-on-surface-variant">{item.status}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
