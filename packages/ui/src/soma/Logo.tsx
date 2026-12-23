import { cn } from '../utils/cn';
import { useTabHidden } from './useMotion';

/*
 * The one place the name is drawn. When the owner supplies the logo, replace this file only.
 * Do not invent a symbol.
 */

export interface LogoProps {
  /** Font size in px. */
  size?: number;
  className?: string;
}

export function Logo({ size = 27, className }: LogoProps) {
  return (
    <span
      className={cn('font-soma-head font-bold leading-none text-soma-ink', className)}
      style={{ fontSize: size, letterSpacing: '-0.035em' }}
    >
      soma
    </span>
  );
}

/** Shown only on the first open of the app. */
export function OpeningSoma({ className }: { className?: string }) {
  const hidden = useTabHidden();
  return (
    <div
      role="status"
      aria-label="Opening Soma"
      className={cn('flex flex-col items-center gap-6', className)}
    >
      <span className="soma-in" aria-hidden="true">
        <Logo size={64} />
      </span>
      <span className="block h-[3px] w-[120px] overflow-hidden bg-soma-band" aria-hidden="true">
        <span
          className={cn('soma-slide block h-[3px] w-10 bg-soma-pen', hidden && 'soma-paused')}
        />
      </span>
    </div>
  );
}
