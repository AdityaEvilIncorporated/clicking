import { useState, type ReactNode } from 'react';
import { cn } from '../utils/cn';
import { useRollingText, useTravels } from './motion';

export interface TokenProps {
  /** The visit. The same visit's token in another place of the page travels there. */
  id: string;
  children: string;
  className?: string;
}

/** A token number that keeps its identity: called in, it goes from the queue to the cabin. */
export function TravellingToken({ id, children, className }: TokenProps) {
  const ref = useTravels<HTMLElement>(`token-${id}`);
  return (
    <strong ref={ref} className={cn('inline-block', className)}>
      {children}
    </strong>
  );
}

/** A short text, such as a number, whose signs roll over when it changes. */
export function RollingText({ children, className }: { children: string; className?: string }) {
  const ref = useRollingText<HTMLSpanElement>(children);
  return (
    <span ref={ref} className={cn('relative inline-block', className)}>
      <span>{children}</span>
    </span>
  );
}

/**
 * Text that is written from left to right when it appears. `on` false: it is simply there. Read
 * once, when the text arrives.
 * On paper and with reduced motion it is always simply there.
 */
export function Written({ on = true, children }: { on?: boolean; children: ReactNode }) {
  const [writes] = useState(on);
  return (
    <div className={cn(writes && 'soma-write')}>
      <div className={cn(writes && 'soma-write-in')}>{children}</div>
    </div>
  );
}
