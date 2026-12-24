import type { ButtonHTMLAttributes } from 'react';
import { cn } from '../utils/cn';
import { Spinner } from './Loading';
import { controlHeight, focusRing } from './shared';
import { useAfterMoment } from './useMotion';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** The step is running. The button is blocked at once and shows it only after a moment. */
  busy?: boolean;
  /** Words shown while busy, for example "Printing". */
  busyLabel?: string;
}

/** The filled button. Use one per area; every other action is a WordAction. */
export function FilledButton({
  busy = false,
  busyLabel,
  disabled,
  className,
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  const working = useAfterMoment(busy);
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cn(
        'soma-press inline-flex items-center justify-center gap-3 whitespace-nowrap rounded-soma bg-soma-pen px-4 font-soma text-soma-md font-semibold text-white hover:bg-soma-deep',
        'disabled:cursor-not-allowed disabled:opacity-60',
        controlHeight,
        focusRing,
        className,
      )}
    >
      {working && <Spinner />}
      {working && busyLabel ? busyLabel : children}
    </button>
  );
}

/** A plain blue word that does something. */
export function WordAction({
  busy = false,
  busyLabel,
  disabled,
  className,
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  const working = useAfterMoment(busy);
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cn(
        'soma-press inline-flex items-center gap-2 whitespace-nowrap font-soma text-soma-md font-semibold text-soma-pen underline-offset-4 hover:text-soma-deep hover:underline',
        'disabled:cursor-not-allowed disabled:opacity-60',
        controlHeight,
        focusRing,
        className,
      )}
    >
      {working && <Spinner size={16} />}
      {working && busyLabel ? busyLabel : children}
    </button>
  );
}
