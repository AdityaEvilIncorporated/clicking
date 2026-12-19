import { cn } from '../utils/cn';

export interface AppBootLoaderProps {
  label?: string;
  /** Full viewport height for app cold boot (<300ms); false for inline preview containers. */
  fullScreen?: boolean;
  className?: string;
}

export function AppBootLoader({
  label = 'Clinic OS',
  fullScreen = true,
  className,
}: AppBootLoaderProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={`Loading ${label}`}
      className={cn(
        'bg-light-background flex flex-col items-center justify-center gap-gutter-sm',
        fullScreen ? 'min-h-screen w-full' : 'min-h-[140px] w-full rounded-xl',
        className,
      )}
    >
      <div className="w-10 h-10 rounded-lg bg-clinical-teal text-light-on-primary flex items-center justify-center font-headline text-headline-md anim-surface-enter shadow-card">
        C
      </div>
      <span className="font-title text-label-sm text-light-on-surface-variant anim-surface-enter">
        {label}
      </span>
    </div>
  );
}
