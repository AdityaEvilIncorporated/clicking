import { useGlidingMark } from './motion';
import { useId, type ReactNode } from 'react';
import { cn } from '../utils/cn';
import { moveWithKeys } from './keys';
import { Mark } from './Mark';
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
  const row = useGlidingMark<HTMLDivElement>(active?.id ?? null);
  return (
    <div className={cn('min-w-0 font-soma', className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-6">
        <div
          ref={row}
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
                data-mark-of={tab.id}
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
                  'relative shrink-0 whitespace-nowrap text-soma-lg',
                  on ? 'font-bold text-soma-ink' : 'font-semibold text-soma-muted',
                  controlHeight,
                  focusRing,
                )}
              >
                {tab.label}
                {on && <Mark />}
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
