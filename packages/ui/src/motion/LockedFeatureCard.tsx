import { Check, Lock } from 'lucide-react';
import { cn } from '../utils/cn';

export interface LockedFeatureCardProps {
  featureName: string;
  description: string;
  onRequest?: () => void;
  requestLabel?: string;
  requested?: boolean;
  requestedLabel?: string;
  className?: string;
}

export function LockedFeatureCard({
  featureName,
  description,
  onRequest,
  requestLabel = 'Request Feature',
  requested = false,
  requestedLabel = 'Feature Requested',
  className,
}: LockedFeatureCardProps) {
  return (
    <article
      className={cn(
        'bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col justify-between gap-gutter-md shadow-card',
        className,
      )}
    >
      <div className="flex items-start gap-gutter-md">
        <div className="w-10 h-10 rounded-lg bg-light-surface-container flex items-center justify-center text-light-on-surface-variant shrink-0">
          <Lock className="w-5 h-5" aria-hidden="true" />
        </div>
        <div className="flex flex-col gap-gutter-xs">
          <h3 className="font-title text-title-md text-light-on-surface">
            {`${featureName} is not active`}
          </h3>
          <p className="font-body text-body-sm text-light-on-surface-variant text-pretty">
            {description}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-end">
        <button
          type="button"
          disabled={requested}
          onClick={onRequest}
          className={cn(
            'min-h-[40px] px-gutter-lg rounded-lg font-label text-label-sm inline-flex items-center gap-gutter-sm',
            'transition-all duration-state-change ease-state-change',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-clinical-teal focus-visible:ring-offset-2',
            requested
              ? 'bg-safety-green-bg text-on-safety-green-bg cursor-default'
              : 'bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover active:scale-[0.98]',
          )}
        >
          {requested && <Check className="w-4 h-4 shrink-0" aria-hidden="true" />}
          <span>{requested ? requestedLabel : requestLabel}</span>
        </button>
      </div>
    </article>
  );
}
