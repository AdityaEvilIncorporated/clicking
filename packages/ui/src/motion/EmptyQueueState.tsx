import { CalendarCheck } from 'lucide-react';
import { cn } from '../utils/cn';

export interface EmptyQueueStateProps {
  title?: string;
  shortcutKey?: string;
  guidancePrefix?: string;
  guidanceSuffix?: string;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}

export function EmptyQueueState({
  title = 'No patients waiting',
  shortcutKey = 'N',
  guidancePrefix = 'Press',
  guidanceSuffix = 'to check in a walk-in patient.',
  actionLabel,
  onAction,
  className,
}: EmptyQueueStateProps) {
  return (
    <article
      className={cn(
        'bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col items-center justify-center text-center gap-gutter-sm min-h-[168px] shadow-card',
        className,
      )}
    >
      <div className="w-10 h-10 rounded-full bg-light-surface-container flex items-center justify-center text-light-on-surface-variant">
        <CalendarCheck className="w-5 h-5" aria-hidden="true" />
      </div>
      <p className="font-title text-title-md text-light-on-surface">{title}</p>
      <p className="font-body text-body-sm text-light-on-surface-variant">
        {guidancePrefix}{' '}
        <kbd className="px-1.5 py-0.5 rounded border border-light-outline-variant bg-light-surface-container-low font-mono text-mono-sm text-light-on-surface">
          {shortcutKey}
        </kbd>{' '}
        {guidanceSuffix}
      </p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className={cn(
            'mt-gutter-xs min-h-[40px] px-gutter-lg rounded-lg',
            'bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover',
            'font-label text-label-sm transition-all duration-state-change ease-state-change active:scale-[0.98]',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-clinical-teal focus-visible:ring-offset-2',
          )}
        >
          {actionLabel}
        </button>
      )}
    </article>
  );
}
