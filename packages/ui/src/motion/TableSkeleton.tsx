import { cn } from '../utils/cn';

export interface TableSkeletonColumn {
  label: string;
  widthClass?: string;
  align?: 'left' | 'right';
}

export interface TableSkeletonProps {
  columns?: ReadonlyArray<TableSkeletonColumn>;
  rows?: number;
  /** 'md' = 56px (h-14, Patients/Clinics/Requests), 'sm' = 44px (h-11, dense tables). */
  density?: 'sm' | 'md';
  className?: string;
}

const DEFAULT_COLUMNS: ReadonlyArray<TableSkeletonColumn> = [
  { label: 'Name', widthClass: 'flex-1' },
  { label: 'Phone', widthClass: 'w-28' },
  { label: 'Last visit', widthClass: 'w-24' },
  { label: 'Action', widthClass: 'w-20', align: 'right' },
];

const BAR_WIDTHS = ['w-3/5', 'w-2/3', 'w-1/2', 'w-3/4'] as const;

export function TableSkeleton({
  columns = DEFAULT_COLUMNS,
  rows = 4,
  density = 'md',
  className,
}: TableSkeletonProps) {
  const rowCount = Math.max(1, rows);
  const rowHeightClass = density === 'sm' ? 'h-11' : 'h-14';

  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading table"
      className={cn(
        'border border-light-outline-variant rounded-lg divide-y divide-light-outline-variant overflow-hidden',
        className,
      )}
    >
      <div className="h-10 px-gutter-md bg-light-surface-container-low flex items-center gap-gutter-md">
        {columns.map((col) => (
          <span
            key={col.label}
            className={cn(
              'font-label text-label-sm text-light-on-surface-variant',
              col.widthClass ?? 'flex-1',
              col.align === 'right' && 'text-right',
            )}
          >
            {col.label}
          </span>
        ))}
      </div>

      {Array.from({ length: rowCount }, (_, rowIdx) => (
        <div
          key={rowIdx}
          className={cn(
            rowHeightClass,
            'px-gutter-md flex items-center gap-gutter-md bg-light-surface',
          )}
        >
          {columns.map((col, colIdx) => {
            const barWidth = BAR_WIDTHS[(rowIdx + colIdx) % BAR_WIDTHS.length] ?? 'w-3/5';
            return (
              <div
                key={col.label}
                className={cn(
                  'flex items-center',
                  col.widthClass ?? 'flex-1',
                  col.align === 'right' && 'justify-end',
                )}
              >
                <div
                  className={cn(
                    'h-3.5 rounded bg-light-surface-container shimmer-box',
                    col.widthClass === 'flex-1' || !col.widthClass ? barWidth : 'w-full',
                  )}
                />
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
