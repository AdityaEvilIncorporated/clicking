import { useId, type InputHTMLAttributes, type SelectHTMLAttributes } from 'react';
import { cn } from '../utils/cn';
import { controlHeight } from './shared';

const control =
  'w-full rounded-none border-0 border-b bg-transparent p-0 font-soma text-soma-lg text-soma-ink placeholder:text-soma-muted focus:outline-none focus:border-soma-pen focus:shadow-[0_2px_0_#1D3FA8] disabled:opacity-60';

interface FieldShell {
  label: string;
  /** Says in words what is wrong or missing. Shown in red. */
  error?: string;
}

function Problem({ id, error }: { id: string; error: string | undefined }) {
  return error ? (
    <p id={id} className="pt-1 text-soma-sm font-semibold text-soma-red">
      {error}
    </p>
  ) : null;
}

export type FieldProps = FieldShell & InputHTMLAttributes<HTMLInputElement>;

/** A label above one underline. */
export function Field({ label, error, id, className, ...rest }: FieldProps) {
  const auto = useId();
  const inputId = id ?? auto;
  return (
    <div className={cn('min-w-0 font-soma', className)}>
      <label htmlFor={inputId} className="block text-soma-sm text-soma-muted">
        {label}
      </label>
      <input
        {...rest}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${inputId}-error` : undefined}
        className={cn(control, controlHeight, error ? 'border-soma-red' : 'border-soma-field')}
      />
      <Problem id={`${inputId}-error`} error={error} />
    </div>
  );
}

export type SelectFieldProps = FieldShell & SelectHTMLAttributes<HTMLSelectElement>;

export function SelectField({ label, error, id, className, children, ...rest }: SelectFieldProps) {
  const auto = useId();
  const inputId = id ?? auto;
  return (
    <div className={cn('min-w-0 font-soma', className)}>
      <label htmlFor={inputId} className="block text-soma-sm text-soma-muted">
        {label}
      </label>
      <select
        {...rest}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${inputId}-error` : undefined}
        className={cn(control, controlHeight, error ? 'border-soma-red' : 'border-soma-field')}
      >
        {children}
      </select>
      <Problem id={`${inputId}-error`} error={error} />
    </div>
  );
}
