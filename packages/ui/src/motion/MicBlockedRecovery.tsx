import { MicOff } from 'lucide-react';
import { cn } from '../utils/cn';

export interface MicBlockedRecoveryProps {
  onRetry?: () => void;
  onFallback?: () => void;
  retryLabel?: string;
  fallbackLabel?: string;
  className?: string;
}

export function MicBlockedRecovery({
  onRetry,
  onFallback,
  retryLabel = 'Retry Microphone',
  fallbackLabel = 'Type or use Templates instead',
  className,
}: MicBlockedRecoveryProps) {
  return (
    <article
      className={cn(
        'bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col justify-between gap-gutter-md shadow-card',
        className,
      )}
    >
      <div className="flex items-start gap-gutter-md">
        <div className="w-10 h-10 rounded-lg bg-safety-red-bg text-on-safety-red-bg flex items-center justify-center shrink-0">
          <MicOff className="w-5 h-5" aria-hidden="true" />
        </div>
        <div className="flex flex-col gap-gutter-xs">
          <h3 className="font-title text-title-md text-light-on-surface">
            Microphone access blocked
          </h3>
          <ol className="font-body text-body-sm text-light-on-surface-variant flex flex-col gap-1">
            <li>1. Click the lock icon in your browser address bar.</li>
            <li>2. Set Microphone to Allow, then retry below.</li>
          </ol>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-gutter-sm">
        {onFallback && (
          <button
            type="button"
            onClick={onFallback}
            className={cn(
              'min-h-[40px] px-gutter-md rounded-lg',
              'text-clinical-teal hover:bg-light-primary-container/50',
              'font-label text-label-sm transition-colors duration-state-change ease-state-change',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-clinical-teal focus-visible:ring-offset-2',
            )}
          >
            {fallbackLabel}
          </button>
        )}
        <button
          type="button"
          onClick={onRetry}
          className={cn(
            'min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface hover:bg-light-surface-container',
            'font-label text-label-sm text-light-on-surface',
            'transition-all duration-state-change ease-state-change active:scale-[0.98]',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-clinical-teal focus-visible:ring-offset-2',
          )}
        >
          {retryLabel}
        </button>
      </div>
    </article>
  );
}
