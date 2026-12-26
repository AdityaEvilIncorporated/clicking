import { PAGE_ROWS, useShowMore, WordAction } from '@clinic-os/ui';
import { nameWithAge } from '../../consult/format';
import type { ConsultQueueItemDto } from '../../lib/consult-api';
import { Panel } from './Panel';

const PANEL_ID = 'consult-queue';

export function QueueButton({
  count,
  open,
  onToggle,
}: {
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <WordAction
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={open ? PANEL_ID : undefined}
    >{`Queue (${count})`}</WordAction>
  );
}

export interface QueuePanelProps {
  items: readonly ConsultQueueItemDto[];
  activeId: string | null;
  onOpen: (encounterId: string) => void;
  onClose: () => void;
}

/** Today's patients. Pressing a name opens that visit. */
export function QueuePanel({ items, activeId, onOpen, onClose }: QueuePanelProps) {
  const { shown, hasMore, showMore } = useShowMore(items);
  return (
    <Panel id={PANEL_ID} label="Consultation queue" onClose={onClose}>
      {items.length === 0 ? (
        <p>No patients in today’s queue.</p>
      ) : (
        <ul className="flex flex-wrap gap-x-8">
          {shown.map((item) => {
            const active = item.encounter_id === activeId;
            return (
              <li key={item.encounter_id} className="flex min-w-0 items-center gap-2 tabular-nums">
                <span className="text-soma-muted">
                  {active
                    ? 'Now'
                    : item.status === 'completed'
                      ? `#${item.token_number} · Done`
                      : `#${item.token_number}`}
                </span>
                <WordAction
                  aria-current={active || undefined}
                  className="!whitespace-normal text-left"
                  onClick={() => onOpen(item.encounter_id)}
                >
                  {nameWithAge(item.patient)}
                </WordAction>
              </li>
            );
          })}
        </ul>
      )}
      {hasMore && <WordAction onClick={showMore}>Show {PAGE_ROWS} more</WordAction>}
    </Panel>
  );
}
