import type { MouseEvent, ReactNode } from 'react';
import { cn } from '../utils/cn';
import { Logo } from './Logo';
import { controlHeight, focusRing } from './shared';

export interface FrameItem {
  id: string;
  label: string;
  href: string;
}

export interface FrameProps {
  items: readonly FrameItem[];
  current: string;
  clinicName?: string;
  /** Signed-in person, shown under the menu on a computer. */
  who?: string;
  onNavigate?: (href: string) => void;
  /** Name of the menu for screen readers. */
  menuLabel?: string;
  children: ReactNode;
  className?: string;
}

/** Page frame: the menu is at the side on a computer and a row on a phone. */
export function Frame({
  items,
  current,
  clinicName,
  who,
  onNavigate,
  menuLabel = 'Main',
  children,
  className,
}: FrameProps) {
  const go = (event: MouseEvent<HTMLAnchorElement>, href: string) => {
    // Leave "open in a new tab" clicks to the browser.
    if (!onNavigate || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    onNavigate(href);
  };
  return (
    <div
      className={cn(
        'flex min-h-screen flex-col bg-white font-soma text-soma-md text-soma-ink md:flex-row',
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-2 bg-soma-side px-2.5 py-3 md:w-44 md:shrink-0 md:py-4 print:hidden">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 px-3">
          <Logo />
          {clinicName && <span className="text-soma-sm text-soma-muted">{clinicName}</span>}
        </div>
        <nav aria-label={menuLabel} className="flex gap-0.5 overflow-x-auto p-1 md:flex-col">
          {items.map((item) => {
            const on = item.id === current;
            return (
              <a
                key={item.id}
                href={item.href}
                aria-current={on ? 'page' : undefined}
                onClick={(e) => go(e, item.href)}
                className={cn(
                  'flex shrink-0 items-center whitespace-nowrap px-2',
                  on ? 'font-bold text-soma-pen' : 'text-soma-ink',
                  controlHeight,
                  focusRing,
                )}
              >
                {item.label}
              </a>
            );
          })}
        </nav>
        {who && (
          <span className="mt-auto hidden px-3 text-soma-sm text-soma-muted md:block">{who}</span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
