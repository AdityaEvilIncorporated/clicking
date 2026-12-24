import type { HTMLAttributes } from 'react';
import { cn } from '../utils/cn';

export type AreaTone = 'work' | 'side' | 'menu' | 'band';

const TONES: Record<AreaTone, string> = {
  work: 'bg-white',
  side: 'bg-soma-wash',
  menu: 'bg-soma-side',
  band: 'bg-soma-band',
};

export interface AreaProps extends HTMLAttributes<HTMLElement> {
  tone?: AreaTone;
}

/** Areas are separated by flat shades of blue, not by lines, boxes or shadows. */
export function Area({ tone = 'side', className, ...rest }: AreaProps) {
  return (
    <section
      {...rest}
      className={cn('min-w-0 p-5 font-soma text-soma-md text-soma-ink', TONES[tone], className)}
    />
  );
}
