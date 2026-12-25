import type { ReactNode } from 'react';
import { MessageLine, OfflineMessage, SkeletonRows, WordAction } from '@clinic-os/ui';
import { useOffline } from '../lib/use-load';

export interface SomaPageProps {
  title: string;
  /** What the page shows, in one short sentence. */
  intro?: string;
  /** One filled button, or word actions. */
  action?: ReactNode;
  children: ReactNode;
}

/** The white work area with a 28 px title (docs/DESIGN.md). */
export function SomaPage({ title, intro, action, children }: SomaPageProps) {
  const offline = useOffline();
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-5 bg-white px-6 pb-7 pt-5 font-soma text-soma-md text-soma-ink">
      <header className="flex flex-wrap items-center gap-x-6 gap-y-1">
        <div className="mr-auto">
          <h1 className="text-[28px] font-bold leading-tight">{title}</h1>
          {intro && <p className="text-soma-muted">{intro}</p>}
        </div>
        {action}
      </header>
      <OfflineMessage offline={offline} />
      {children}
    </div>
  );
}

export interface LoadedProps<T> {
  /** For screen readers while loading, for example "Loading the team". */
  label: string;
  data: T | null;
  failed: boolean;
  onRetry: () => void;
  children: (data: T) => ReactNode;
}

/** Grey rows, then the data. If loading failed: what to do, with older data still readable. */
export function Loaded<T>({ label, data, failed, onRetry, children }: LoadedProps<T>) {
  return (
    <>
      {failed && (
        <MessageLine tone="danger" lead="This did not load.">
          Check your internet, then <WordAction onClick={onRetry}>try again</WordAction>
        </MessageLine>
      )}
      {data ? children(data) : !failed && <SkeletonRows label={label} rows={6} />}
    </>
  );
}
