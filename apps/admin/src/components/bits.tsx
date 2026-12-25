// Small pieces the admin pages share, made from the Soma tokens (docs/DESIGN.md).
import { useId, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { cn, MessageLine, WordAction } from '@clinic-os/ui';

export function Check({
  label,
  checked,
  onChange,
  className,
  disabled,
}: {
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <label className={cn('flex min-h-[44px] cursor-pointer items-center gap-3', className)}>
      <input
        type="checkbox"
        className="h-5 w-5 shrink-0 accent-soma-pen"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

export function TextArea({
  label,
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string }) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-soma-sm text-soma-muted">
        {label}
      </label>
      <textarea
        rows={3}
        {...rest}
        id={id}
        className="w-full rounded-none border-0 border-b border-soma-field bg-transparent p-0 py-1 text-soma-md placeholder:text-soma-muted focus:border-soma-pen focus:shadow-[0_2px_0_#1D3FA8] focus:outline-none"
      />
    </div>
  );
}

/** Names and values in a plain list. */
export function Facts({
  items,
  label,
}: {
  items: readonly (readonly [string, ReactNode])[];
  label: string;
}) {
  return (
    <dl aria-label={label} className="tabular-nums">
      {items.map(([name, value]) => (
        <div
          key={name}
          className="flex flex-wrap justify-between gap-x-6 border-b border-soma-row py-2"
        >
          <dt className="text-soma-muted">{name}</dt>
          <dd className="text-right font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Heading({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6">
      <h2 className="text-soma-h2 font-semibold">{children}</h2>
      {action}
    </div>
  );
}

/** What went wrong, and a way to try again when there is one. */
export function Problem({ text, onRetry }: { text: string | null; onRetry?: () => void }) {
  if (!text) return null;
  return (
    <MessageLine tone="danger" lead={text}>
      {onRetry && <WordAction onClick={onRetry}>Try again</WordAction>}
    </MessageLine>
  );
}

/** The last thing that was saved, until the next one or until closed. */
export function Saved({ text, onClose }: { text: string | null; onClose: () => void }) {
  if (!text) return null;
  return (
    <MessageLine lead={text}>
      <WordAction onClick={onClose}>Close</WordAction>
    </MessageLine>
  );
}
