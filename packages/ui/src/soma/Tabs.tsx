import { useId, type ReactNode } from 'react';
import { cn } from '../utils/cn';
import { moveWithKeys } from './keys';
import { controlHeight, focusRing } from './shared';

export interface TabItem<V extends string> {
  id: V;
  label: string;
  content: ReactNode;
}

export interface TabsProps<V extends string> {
  label: string;
  tabs: readonly TabItem<V>[];
  value: V;
  onChange: (id: V) => void;
  /** Shown at the end of the row of tabs, for example a filter. */
  aside?: ReactNode;
  className?: string;
}

export function Tabs<V extends string>({
  label,
  tabs,
  value,
  onChange,
  aside,
  className,
}: TabsProps<V>) {
  const base = useId();
  const active = tabs.find((t) => t.id === value) ?? tabs[0];
  return (
    <div className={cn('min-w-0 font-soma', className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-6">
        <div
          role="tablist"
          aria-label={label}
          className="flex gap-6 max-w-full overflow-x-auto p-1"
        >
          {tabs.map((tab, i) => {
            const on = tab === active;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`${base}-${tab.id}`}
                aria-selected={on}
                aria-controls={on ? `${base}-panel` : undefined}
                tabIndex={on ? 0 : -1}
                onClick={() => onChange(tab.id)}
                onKeyDown={(e) =>
                  moveWithKeys(e, i, tabs.length, (n) => {
                    const next = tabs[n];
                    if (next) onChange(next.id);
                  })
                }
                className={cn(
                  'shrink-0 whitespace-nowrap border-b-2 text-soma-lg',
                  on
                    ? 'border-soma-pen font-bold text-soma-ink'
                    : 'border-transparent font-semibold text-soma-muted',
                  controlHeight,
                  focusRing,
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        {aside}
      </div>
      {active && (
        <div
          key={active.id}
          role="tabpanel"
          id={`${base}-panel`}
          aria-labelledby={`${base}-${active.id}`}
          className="soma-in pt-3"
        >
          {active.content}
        </div>
      )}
    </div>
  );
}
