import { cn } from '../utils/cn';
import { controlHeight, focusRing } from './shared';

export interface OnOffProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
}

/** A switch that says On or Off in words. */
export function OnOff({ label, checked, onChange, disabled, className }: OnOffProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'flex w-full items-center justify-between gap-4 text-left font-soma text-soma-lg text-soma-ink disabled:opacity-60',
        controlHeight,
        focusRing,
        className,
      )}
    >
      <span>{label}</span>
      <span
        className={cn('relative py-0.5 font-bold', checked ? 'text-soma-pen' : 'text-soma-muted')}
      >
        {checked ? 'On' : 'Off'}
        <span
          aria-hidden="true"
          className={cn(
            'soma-switch absolute inset-x-0 bottom-0 h-0.5 bg-soma-pen',
            !checked && 'soma-off',
          )}
        />
      </span>
    </button>
  );
}
