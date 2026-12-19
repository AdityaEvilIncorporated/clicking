import { cn } from '../utils/cn';

export interface DockToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  tone?: 'active' | 'trial';
  disabled?: boolean;
  id?: string;
  className?: string;
}

export function DockToggleSwitch({
  checked,
  onChange,
  label,
  description,
  tone = 'active',
  disabled = false,
  id,
  className,
}: DockToggleSwitchProps) {
  const checkedBg = tone === 'trial' ? 'bg-safety-amber' : 'bg-clinical-teal';

  return (
    <div className={cn('flex w-full items-center justify-between gap-gutter-md', className)}>
      <div className="flex flex-col">
        <span className="font-label text-label-lg text-light-on-surface">{label}</span>
        {description && (
          <span className="font-body text-body-sm text-light-on-surface-variant">
            {description}
          </span>
        )}
      </div>

      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative inline-flex items-center w-10 h-6 rounded-full shrink-0',
          'transition-colors duration-state-change ease-state-change',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-clinical-teal focus-visible:ring-offset-2',
          checked ? checkedBg : 'bg-light-outline-variant',
          disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'inline-block w-4 h-4 rounded-full bg-light-surface shadow-sm',
            'transition-transform duration-state-change ease-state-change',
            checked ? 'translate-x-5' : 'translate-x-1',
          )}
        />
      </button>
    </div>
  );
}
