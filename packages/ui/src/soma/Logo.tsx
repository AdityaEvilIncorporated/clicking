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

export type LogoTone = 'light' | 'dark';

/** The owner's mark (designs/soma/logo). Same drawing as the files; colours are not changed. */
export function LogoMark({
  size = 27,
  tone = 'light',
  className,
}: LogoProps & { tone?: LogoTone }) {
  const dark = tone === 'dark';
  return (
    <svg
      viewBox="0 0 256 256"
      width={size}
      height={size}
      className={cn('shrink-0', className)}
      aria-hidden="true"
      focusable="false"
    >
      <rect width="256" height="256" rx="48" fill={dark ? '#111111' : '#F5F3EE'} />
      <path d="M82 126A56 56 0 0 1 194 126Z" fill={dark ? '#F0EFEA' : '#111111'} />
      <path d="M174 130A56 56 0 0 1 62 130Z" fill="#2E6F73" />
    </svg>
  );
}

export function Logo({ size = 27, className, tone = 'light' }: LogoProps & { tone?: LogoTone }) {
  return (
    <span className={cn('inline-flex items-center gap-[0.3em]', className)}>
      <LogoMark size={Math.round(size * 1.1)} tone={tone} />
      <span
        className="font-soma-head font-bold leading-none text-soma-ink"
        style={{ fontSize: size, letterSpacing: '-0.035em' }}
      >
        soma
      </span>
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
