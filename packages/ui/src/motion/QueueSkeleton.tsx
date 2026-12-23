import { cn } from '../utils/cn';

export interface QueueSkeletonProps {
  /** Number of 56px rows to render (defaults to 4, matching Stitch S1). */
  rows?: number;
  className?: string;
}

const NAME_WIDTHS = ['w-36', 'w-44', 'w-32', 'w-40'] as const;
const META_WIDTHS = ['w-24', 'w-20', 'w-28', 'w-24'] as const;

export function QueueSkeleton({ rows = 4, className }: QueueSkeletonProps) {
  const rowCount = Math.max(1, rows);

  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading queue"
      className={cn(
        'border border-light-outline-variant rounded-lg divide-y divide-light-outline-variant overflow-hidden',
        className,
      )}
    >
      <div className="h-10 px-gutter-md bg-light-surface-container-low flex items-center gap-gutter-md">
        <span className="font-label text-label-sm text-light-on-surface-variant w-14">Token</span>
        <span className="font-label text-label-sm text-light-on-surface-variant flex-1">
          Patient
        </span>
        <span className="font-label text-label-sm text-light-on-surface-variant w-20">Status</span>
        <span className="font-label text-label-sm text-light-on-surface-variant w-16 text-right">
          Action
        </span>
      </div>

      {Array.from({ length: rowCount }, (_, idx) => {
        const nameWidth = NAME_WIDTHS[idx % NAME_WIDTHS.length] ?? 'w-36';
        const metaWidth = META_WIDTHS[idx % META_WIDTHS.length] ?? 'w-24';

        return (
          <div
            key={idx}
            className="h-14 px-gutter-md flex items-center gap-gutter-md bg-light-surface"
          >
            <div className="h-6 w-12 rounded-full bg-light-surface-container shimmer-box shrink-0" />
            <div className="flex-1 flex flex-col gap-1.5 min-w-0">
              <div
                className={cn('h-3.5 rounded bg-light-surface-container shimmer-box', nameWidth)}
              />
              <div
                className={cn('h-2.5 rounded bg-light-surface-container shimmer-box', metaWidth)}
              />
            </div>
            <div className="h-5 w-16 rounded-full bg-light-surface-container shimmer-box shrink-0" />
            <div className="h-7 w-14 rounded-lg bg-light-surface-container shimmer-box shrink-0" />
          </div>
        );
      })}
    </div>
  );
}
