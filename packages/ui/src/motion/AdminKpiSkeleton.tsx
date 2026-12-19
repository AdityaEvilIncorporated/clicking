import { cn } from '../utils/cn';

export interface AdminKpiSkeletonProps {
  /** Number of executive KPI cards (defaults to 5, matching Stitch B2 Admin Overview). */
  cards?: number;
  className?: string;
}

export function AdminKpiSkeleton({ cards = 5, className }: AdminKpiSkeletonProps) {
  const count = Math.max(1, cards);

  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading overview metrics"
      className={cn('grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-gutter-md', className)}
    >
      {Array.from({ length: count }, (_, idx) => (
        <div
          key={idx}
          className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md min-h-[108px] flex flex-col justify-between gap-gutter-sm shadow-card"
        >
          <div className="h-3.5 w-24 rounded bg-light-surface-container shimmer-box" />
          <div className="h-7 w-20 rounded bg-light-surface-container shimmer-box" />
          <div className="h-3 w-28 rounded bg-light-surface-container shimmer-box" />
        </div>
      ))}
    </div>
  );
}
