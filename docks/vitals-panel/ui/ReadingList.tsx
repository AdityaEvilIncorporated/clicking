import { PAGE_ROWS, useShowMore, WordAction } from '@clinic-os/ui';
import type { VitalsEntryRecord } from '../api/schemas';
import { formatRecordedAt, readings } from './readings';

/** Past readings as plain lines, newest first. */
export function ReadingList({ entries }: { entries: readonly VitalsEntryRecord[] }) {
  const { shown, hasMore, showMore } = useShowMore(entries);
  return (
    <>
      <ul className="tabular-nums">
        {shown.map((v) => (
          <li key={v.id} className="border-b border-soma-row py-2">
            {readings(v)}
            <span className="block text-soma-sm text-soma-muted">
              {formatRecordedAt(v.recorded_at)}
            </span>
          </li>
        ))}
      </ul>
      {hasMore && (
        <WordAction className="self-start" onClick={showMore}>
          Show {PAGE_ROWS} more
        </WordAction>
      )}
    </>
  );
}
