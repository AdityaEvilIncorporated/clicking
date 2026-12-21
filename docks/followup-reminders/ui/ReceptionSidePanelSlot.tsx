import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { CalendarClock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatShortDueDate, type ReminderQueueItem } from '../api/schemas';
import { fetchReminderQueue } from './api-client';

/** Lazy-loaded `reception.side-panel` slot showing due follow-up count and next reminders. */
export default function ReceptionSidePanelSlot(props: DockSlotProps = {}) {
  const fetcher =
    typeof props.fetcher === 'function' ? (props.fetcher as typeof fetch) : undefined;
  const skipInitialFetch = props.skipInitialFetch === true;
  const initialItems = Array.isArray(props.initialItems)
    ? (props.initialItems as ReminderQueueItem[])
    : undefined;
  const [items, setItems] = useState<ReminderQueueItem[]>(initialItems ?? []);
  const [dueCount, setDueCount] = useState<number>(initialItems?.length ?? 0);

  useEffect(() => {
    if (skipInitialFetch || initialItems !== undefined) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchReminderQueue('due', fetcher ? { fetcher } : {});
        if (cancelled) return;
        setItems(res.items.slice(0, 5));
        setDueCount(res.counts.due);
      } catch {
        // Keep silent in side-panel widget.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetcher, initialItems, skipInitialFetch]);

  return (
    <div
      data-followup-reception-slot=""
      className="mt-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-sm flex flex-col gap-gutter-xs"
    >
      <div className="flex items-center justify-between gap-gutter-xs">
        <span className="font-label text-label-sm text-light-on-surface inline-flex items-center gap-1.5">
          <CalendarClock className="w-3.5 h-3.5 text-clinical-teal" aria-hidden="true" />
          Follow-ups Due
        </span>
        <span className="font-mono text-mono-sm tabular-nums text-clinical-teal">{dueCount}</span>
      </div>

      {items.length === 0 ? (
        <p className="font-body text-body-sm text-light-on-surface-variant">
          No follow-ups due today.
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-gutter-xs font-body text-body-sm"
            >
              <span className="truncate text-light-on-surface">{item.patient_name}</span>
              <span className="font-mono text-mono-sm tabular-nums text-light-on-surface-variant shrink-0">
                {formatShortDueDate(item.due_date, item.language)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
