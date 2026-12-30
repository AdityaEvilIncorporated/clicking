import { useId } from 'react';
import { Mark } from './Mark';
import { useGlidingMark } from './motion';
import { cn } from '../utils/cn';
import { moveWithKeys } from './keys';
import { controlHeight, focusRing } from './shared';

export interface ChoiceOption<V extends string> {
  value: V;
  label: string;
}

export interface ChoiceProps<V extends string> {
  label: string;
  options: readonly ChoiceOption<V>[];
  /** null: nothing is chosen yet. Nothing is ever chosen for the person. */
  value: V | null;
  onChange: (value: V) => void;
  disabled?: boolean;
  className?: string;
}

/** Choices are words; the chosen one is underlined and bold. */
export function Choice<V extends string>({
  label,
  options,
  value,
  onChange,
  disabled = false,
  className,
}: ChoiceProps<V>) {
  const labelId = useId();
  const chosen = options.findIndex((o) => o.value === value);
  const row = useGlidingMark<HTMLDivElement>(chosen < 0 ? null : value);
  return (
    <div className={cn('min-w-0 font-soma', className)}>
      <span id={labelId} className="block text-soma-sm text-soma-muted">
        {label}
      </span>
      <div ref={row} role="radiogroup" aria-labelledby={labelId} className="flex flex-wrap gap-x-6">
        {options.map((option, i) => {
          const on = i === chosen;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              data-mark-of={option.value}
              aria-checked={on}
              tabIndex={disabled ? -1 : i === Math.max(chosen, 0) ? 0 : -1}
              disabled={disabled}
              onClick={() => {
                if (!disabled) onChange(option.value);
              }}
              onKeyDown={(e) => {
                if (disabled) return;
                moveWithKeys(e, i, options.length, (n) => {
                  const next = options[n];
                  if (next) onChange(next.value);
                });
              }}
              className={cn(
                'relative text-soma-lg',
                on ? 'font-bold text-soma-ink' : 'text-soma-muted',
                disabled && 'cursor-not-allowed opacity-60',
                controlHeight,
                focusRing,
              )}
            >
              {option.label}
              {on && <Mark />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
