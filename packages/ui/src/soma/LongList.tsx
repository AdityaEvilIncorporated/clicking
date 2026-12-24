import { memo, useEffect, useState, type Key, type ReactNode } from 'react';
import { cn } from '../utils/cn';
import { WordAction } from './Button';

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

interface RowProps<T> {
  item: T;
  render: (item: T) => ReactNode;
  live: boolean;
}

function RowImpl<T>({ item, render, live }: RowProps<T>) {
  // Read once, when the row arrives: only a new row moves.
  const [isNew] = useState(live);
  return (
    <li
      className={cn(
        'flex min-h-[56px] items-center gap-4 border-b border-soma-row px-3 tabular-nums',
        isNew && 'soma-in',
      )}
    >
      {render(item)}
    </li>
  );
}

const Row = memo(RowImpl) as typeof RowImpl;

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
  return (
    <div className={cn('font-soma text-soma-md text-soma-ink', className)}>
      <ul aria-label={label}>
        {shown.map((item) => (
          <Row key={itemKey(item)} item={item} render={renderItem} live={live} />
        ))}
      </ul>
      {hasMore && <WordAction onClick={showMore}>Show {PAGE_ROWS} more</WordAction>}
    </div>
  );
}
