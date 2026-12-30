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

export interface NotBuiltPageProps {
  /** The dock's id. */
  dock: string;
  name: string;
  description: string;
}

/** The page of a feature that is planned. It promises no date. */
export function NotBuiltPage({ dock, name, description }: NotBuiltPageProps) {
  return (
    <section data-dock-page={dock} className="max-w-xl p-6 font-soma text-soma-md text-soma-ink">
      <h1 className="font-soma-head text-soma-title">{name}</h1>
      <p className="pt-3">{description}</p>
      <p className="py-3 text-soma-muted">This is planned and does not work yet.</p>
      <a
        href="/docks"
        className="inline-flex min-h-[44px] items-center font-semibold text-soma-pen underline-offset-4 hover:text-soma-deep hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-soma-pen md:min-h-[40px]"
      >
        See your clinic’s features
      </a>
    </section>
  );
}
