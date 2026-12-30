import {
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type Key,
  type ReactNode,
} from 'react';
import { cn } from '../utils/cn';
import { WordAction } from './Button';
import { PAGE_ROWS, useListIsLive, useRowArrival, useShowMore } from './LongList';
import { useSlidingRows } from './motion';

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
  /** With less room than this, each row becomes a block with the column name beside each value. */
  minWidth?: number;
  className?: string;
}

const NARROW_CELL =
  'flex items-center gap-3 py-1 text-left empty:hidden before:w-24 before:shrink-0 before:text-soma-sm before:text-soma-muted before:content-[attr(data-label)]';

/** True while the element has less room than `minWidth`. */
function useNarrow(minWidth: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setNarrow(el.clientWidth > 0 && el.clientWidth < minWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [minWidth]);
  return { ref, narrow };
}

interface ArrivingRowProps extends HTMLAttributes<HTMLTableRowElement> {
  index: number;
  live: boolean;
}

function ArrivingRow({ index, live, className, ...rest }: ArrivingRowProps) {
  const arrival = useRowArrival(index, live);
  return <tr {...rest} style={arrival.style} className={cn(className, arrival.className)} />;
}

/** Rows and columns; on a small screen, one block per row, so no action hides behind a swipe. */
export function Table<T>({
  caption,
  columns,
  rows,
  rowKey,
  minWidth = 520,
  className,
}: TableProps<T>) {
  const { shown, hasMore, showMore } = useShowMore(rows);
  const { ref, narrow } = useNarrow(minWidth);
  const live = useListIsLive();
  const body = useSlidingRows<HTMLTableSectionElement>(narrow ? 'blocks' : 'rows');
  return (
    <div className={cn('font-soma text-soma-md text-soma-ink', className)}>
      <div ref={ref} className="overflow-x-auto">
        {/* The roles are spelled out because `display: block` can drop a table's own. */}
        <table
          role="table"
          className={cn(
            'w-full border-separate border-spacing-0 tabular-nums',
            narrow && 'block border-t border-soma-row',
          )}
          style={narrow ? undefined : { minWidth }}
        >
          <caption className="sr-only">{caption}</caption>
          <thead role="rowgroup" className={cn(narrow && 'sr-only')}>
            <tr role="row">
              {columns.map((c) => (
                <th
                  key={c.id}
                  scope="col"
                  role="columnheader"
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
          <tbody ref={body} role="rowgroup" className={cn(narrow && 'block')}>
            {shown.map((row, index) => (
              <ArrivingRow
                key={rowKey(row)}
                data-row={String(rowKey(row))}
                index={index}
                live={live}
                role="row"
                className={cn(narrow && 'block border-b border-soma-row py-2')}
              >
                {columns.map((c, i) => {
                  const Cell = i === 0 ? 'th' : 'td';
                  return (
                    <Cell
                      key={c.id}
                      scope={i === 0 ? 'row' : undefined}
                      role={i === 0 ? 'rowheader' : 'cell'}
                      data-label={c.header}
                      className={cn(
                        'px-3 font-normal',
                        narrow
                          ? i === 0
                            ? 'block py-1 text-left'
                            : NARROW_CELL
                          : cn(
                              'border-b border-soma-row py-2 align-middle',
                              c.numeric ? 'text-right' : 'text-left',
                            ),
                      )}
                    >
                      {c.cell(row)}
                    </Cell>
                  );
                })}
              </ArrivingRow>
            ))}
          </tbody>
        </table>
      </div>
      {hasMore && <WordAction onClick={showMore}>Show {PAGE_ROWS} more</WordAction>}
    </div>
  );
}
