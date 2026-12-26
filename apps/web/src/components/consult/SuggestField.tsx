import { cn, Field } from '@clinic-os/ui';
import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';

export interface Suggestion {
  key: string;
  content: ReactNode;
  onPick: () => void;
}

export interface SuggestFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  suggestions: readonly Suggestion[];
  listLabel: string;
  placeholder?: string;
  /** Enter with nothing chosen in the list. */
  onEnter?: () => void;
  /** Said above the list, for example that a search is running. */
  status?: string;
  /** Whether focusing the input opens the suggestion list immediately. */
  openOnFocus?: boolean;
  className?: string;
}

/**
 * A field with suggestions under it. The keyboard stays in the field: arrows choose, Enter picks,
 * Escape closes. The list lies over the page, so nothing below it moves.
 */
export function SuggestField({
  label,
  value,
  onChange,
  suggestions,
  listLabel,
  placeholder,
  onEnter,
  status,
  openOnFocus = true,
  className,
}: SuggestFieldProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(-1);
  const shown = open && (suggestions.length > 0 || Boolean(status));
  const active = shown ? suggestions[at] : undefined;

  const pick = (s: Suggestion) => {
    s.onPick();
    setOpen(false);
    setAt(-1);
  };
  const move = (by: number) => {
    const n = suggestions.length;
    setOpen(true);
    if (n > 0) setAt((prev) => (prev < 0 && by < 0 ? n - 1 : (prev + by + n) % n));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      move(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Escape' && shown) {
      e.preventDefault();
      setOpen(false);
      setAt(-1);
    } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (active) pick(active);
      else {
        if (!openOnFocus) {
          setOpen(false);
          setAt(-1);
        }
        onEnter?.();
      }
    }
  };

  return (
    <div className={cn('relative min-w-0', className)}>
      <Field
        label={label}
        value={value}
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={shown}
        aria-controls={shown ? listId : undefined}
        aria-activedescendant={active ? `${listId}-${at}` : undefined}
        onFocus={() => {
          if (openOnFocus) setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
          setAt(-1);
        }}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(openOnFocus || e.target.value.trim().length > 0);
          setAt(-1);
        }}
        onKeyDown={onKeyDown}
        {...(placeholder ? { placeholder } : {})}
      />
      {shown && (
        <div className="soma-in absolute inset-x-0 top-full z-20 max-h-72 overflow-y-auto bg-soma-band">
          {status && (
            <p role="status" className="px-3 py-2 text-soma-md">
              {status}
            </p>
          )}
          <ul id={listId} role="listbox" aria-label={listLabel}>
            {suggestions.map((s, i) => (
              <li
                key={s.key}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === at}
                // Keep the keyboard in the field: a press must not blur it before the click.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(s)}
                className={cn(
                  'flex min-h-[44px] cursor-pointer flex-wrap items-center gap-x-3 px-3 py-1 text-soma-md hover:bg-soma-side md:min-h-[40px]',
                  i === at &&
                    'bg-white font-semibold outline outline-2 -outline-offset-2 outline-soma-pen',
                )}
              >
                {s.content}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
