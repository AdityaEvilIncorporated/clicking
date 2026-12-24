import type { Key, ReactNode } from 'react';
import { cn } from '../utils/cn';
import { WordAction } from './Button';
import { PAGE_ROWS, useShowMore } from './LongList';

export interface TableColumn<T> {
  id: string;
  header: string;
  cell: (row: T) => ReactNode;
  /** Right align, for amounts. */
  numeric?: boolean;
}

export interface TableProps<T> {
  /** Read by screen readers. */
  caption: string;
  columns: readonly TableColumn<T>[];
  rows: readonly T[];
  rowKey: (row: T) => Key;
  minWidth?: number;
  className?: string;
}

export function Table<T>({
  caption,
  columns,
  rows,
  rowKey,
  minWidth = 520,
  className,
}: TableProps<T>) {
  const { shown, hasMore, showMore } = useShowMore(rows);
  return (
    <div className={cn('font-soma text-soma-md text-soma-ink', className)}>
      <div className="overflow-x-auto">
        <table
          className="w-full border-separate border-spacing-0 tabular-nums"
          style={{ minWidth }}
        >
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {columns.map((c) => (
                <th
                  key={c.id}
                  scope="col"
                  className={cn(
                    'bg-soma-wash px-3 py-2 text-soma-sm font-normal text-soma-muted',
                    c.numeric ? 'text-right' : 'text-left',
                  )}
                >
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={rowKey(row)}>
                {columns.map((c, i) => {
                  const Cell = i === 0 ? 'th' : 'td';
                  return (
                    <Cell
                      key={c.id}
                      scope={i === 0 ? 'row' : undefined}
                      className={cn(
                        'border-b border-soma-row px-3 py-2 align-middle font-normal',
                        c.numeric ? 'text-right' : 'text-left',
                      )}
                    >
                      {c.cell(row)}
                    </Cell>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hasMore && <WordAction onClick={showMore}>Show {PAGE_ROWS} more</WordAction>}
    </div>
  );
}
