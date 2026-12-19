import { CloudOff } from 'lucide-react';
import { cn } from '../utils/cn';

export interface OfflineHairlineBarProps {
  /** Renders ONLY when offline is true (zero banners when online). */
  offline: boolean;
  /** Optional count of locally queued visits/changes waiting to sync. */
  pendingCount?: number;
  message?: string;
  syncLabel?: string;
  className?: string;
}

export function OfflineHairlineBar({
  offline,
  pendingCount,
  message,
  syncLabel = 'Auto-syncing',
  className,
}: OfflineHairlineBarProps) {
  if (!offline) {
    return null;
  }

  const resolvedMessage =
    message ??
    (pendingCount !== undefined && pendingCount > 0
      ? `Offline · ${pendingCount} ${pendingCount === 1 ? 'visit' : 'visits'} saved locally`
      : 'Offline · Changes saved locally — will sync automatically');

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'h-[28px] bg-safety-amber-bg text-on-safety-amber-bg border-b border-light-outline-variant px-gutter-md flex items-center justify-between anim-surface-enter',
        className,
      )}
    >
      <span className="font-label text-label-sm inline-flex items-center gap-1.5 tabular-nums truncate">
        <CloudOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{resolvedMessage}</span>
      </span>
      <span className="font-mono text-mono-sm shrink-0 ml-gutter-md">{syncLabel}</span>
    </div>
  );
}
