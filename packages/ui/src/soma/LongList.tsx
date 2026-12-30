import { memo, useEffect, useState, type CSSProperties, type Key, type ReactNode } from 'react';
import { cn } from '../utils/cn';
import { WordAction } from './Button';
import { useSlidingRows } from './motion';

export const PAGE_ROWS = 20;

/** Draws 20 rows, then 20 more on request. Drawing hundreds at once freezes a slow computer. */
export function useShowMore<T>(items: readonly T[]) {
  const [limit, setLimit] = useState(PAGE_ROWS);
  return {
    shown: items.slice(0, limit),
    hasMore: items.length > limit,
    showMore: () => setLimit((n) => n + PAGE_ROWS),
  };
}

/** False for rows drawn with the list, true for rows that arrive later, which may move. */
export function useListIsLive(): boolean {
  const [live, setLive] = useState(false);
  useEffect(() => setLive(true), []);
  return live;
}

const TURNS = 10;

/** The movement of a row, decided once, when it is drawn: with its list, or arriving later. */
export function useRowArrival(
  index: number,
  live: boolean,
): { className: string; style: CSSProperties } {
  const [arrival] = useState(() =>
    live
      ? { className: 'soma-in', style: {} }
      : index < TURNS
        ? { className: 'soma-row-in', style: { '--soma-turn': index } as CSSProperties }
        : { className: '', style: {} },
  );
  return arrival;
}

interface RowProps<T> {
  id: string;
  index: number;
  item: T;
  render: (item: T) => ReactNode;
  live: boolean;
}

function RowImpl<T>({ id, index, item, render, live }: RowProps<T>) {
  const arrival = useRowArrival(index, live);
  return (
    <li
      data-row={id}
      style={arrival.style}
      className={cn(
        'flex min-h-[56px] items-center gap-4 border-b border-soma-row px-3 tabular-nums',
        arrival.className,
      )}
    >
      {render(item)}
    </li>
  );
}

// A row's number only matters when it arrives, so a row that only moves up is not drawn again.
const Row = memo(
  RowImpl,
  (a, b) => a.id === b.id && a.item === b.item && a.render === b.render,
) as typeof RowImpl;

export interface LongListProps<T> {
  label: string;
  items: readonly T[];
  itemKey: (item: T) => Key;
  /** Keep this function stable (module level or useCallback) so unchanged rows are not redrawn. */
  renderItem: (item: T) => ReactNode;
  className?: string;
}

export function LongList<T>({ label, items, itemKey, renderItem, className }: LongListProps<T>) {
  const { shown, hasMore, showMore } = useShowMore(items);
  const live = useListIsLive();
  const list = useSlidingRows<HTMLUListElement>();
  return (
    <div className={cn('font-soma text-soma-md text-soma-ink', className)}>
      <ul ref={list} aria-label={label}>
        {shown.map((item, i) => (
          <Row
            key={itemKey(item)}
            id={String(itemKey(item))}
            index={i}
            item={item}
            render={renderItem}
            live={live}
          />
        ))}
      </ul>
      {hasMore && <WordAction onClick={showMore}>Show {PAGE_ROWS} more</WordAction>}
    </div>
  );
}
