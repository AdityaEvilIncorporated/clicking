import { FilledButton } from '../soma/Button';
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

/** The page of a feature the clinic doesn't have. */
export function LockedFeatureCard({
  featureName,
  description,
  onRequest,
  requestLabel = 'Ask for this feature',
  requested = false,
  requestedLabel = 'Request sent.',
  className,
}: LockedFeatureCardProps) {
  return (
    <section className={cn('max-w-xl p-6 font-soma text-soma-md text-soma-ink', className)}>
      <h1 className="font-soma-head text-soma-title">{`${featureName} is not active`}</h1>
      <p className="py-3 text-soma-muted">{description}</p>
      {requested ? (
        <p role="status">{requestedLabel}</p>
      ) : (
        <FilledButton onClick={onRequest}>{requestLabel}</FilledButton>
      )}
    </section>
  );
}
