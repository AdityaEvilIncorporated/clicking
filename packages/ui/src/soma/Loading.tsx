import { cn } from '../utils/cn';
import { useTabHidden } from './useMotion';

export function Spinner({ size = 18, className }: { size?: number; className?: string }) {
  const hidden = useTabHidden();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      aria-hidden="true"
      className={cn('soma-spin block shrink-0', hidden && 'soma-paused', className)}
    >
      <circle
        cx="9"
        cy="9"
        r="7"
        fill="none"
        stroke="currentColor"
        strokeOpacity=".3"
        strokeWidth="2"
      />
      <path d="M9 2a7 7 0 0 1 7 7" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

export interface SkeletonProps {
  width?: number | string;
  height?: number | string;
  className?: string;
}

/** A pale shape in the place, and the size, of data still to come. */
export function Skeleton({ width = '100%', height = 14, className }: SkeletonProps) {
  const hidden = useTabHidden();
  return (
    <span
      aria-hidden="true"
      className={cn('soma-wait block bg-soma-band', hidden && 'soma-paused', className)}
      style={{ width, height }}
    />
  );
}

/** Rows the same height as a LongList row, so nothing jumps when the data arrives. */
export function SkeletonRows({ rows = 4, label }: { rows?: number; label: string }) {
  return (
    <div role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-[56px] items-center gap-4 border-b border-soma-row px-3">
          <Skeleton width={46} height={22} />
          <Skeleton width={i % 2 ? 130 : 170} />
        </div>
      ))}
    </div>
  );
}
