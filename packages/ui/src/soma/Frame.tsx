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
  /** Optional clinic switcher rendered below the logo for multi-clinic staff. */
  clinicSwitcher?: ReactNode;
  /** Signed-in person, shown under the menu on a computer. */
  who?: string;
  /** Quiet control shown under the menu (for example, "Report a problem"). */
  footer?: ReactNode;
  /** Opens a page without loading the app again: from the menu, and from any link in a page. */
  onNavigate?: (href: string) => void;
  /** Name of the menu for screen readers. */
  menuLabel?: string;
  children: ReactNode;
  className?: string;
}

/** The page address behind a click on a link of this app, or null when the browser should act. */
function pageOf(event: MouseEvent<HTMLElement>): string | null {
  // Leave "open in a new tab" clicks to the browser.
  if (event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!link || link.hasAttribute('download') || link.hasAttribute('target')) return null;
  const href = link.getAttribute('href') ?? '';
  return /^\/(?!\/|api\/)/.test(href) ? href : null;
}

/** Page frame: the menu is at the side on a computer and a row on a phone. */
export function Frame({
  items,
  current,
  clinicName,
  clinicSwitcher,
  who,
  footer,
  onNavigate,
  menuLabel = 'Main',
  children,
  className,
}: FrameProps) {
  const go = (event: MouseEvent<HTMLElement>) => {
    const href = onNavigate ? pageOf(event) : null;
    if (href === null) return;
    event.preventDefault();
    onNavigate?.(href);
  };
  return (
    // Not a control itself: it only catches the clicks of the links inside, which stay links.
    <div
      onClick={go}
      className={cn(
        'flex min-h-screen flex-col bg-white font-soma text-soma-md text-soma-ink md:flex-row',
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-2 bg-soma-side px-2.5 py-3 md:w-44 md:shrink-0 md:py-4 print:hidden">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 px-3">
          <Logo />
          {clinicName && !clinicSwitcher && (
            <span className="text-soma-sm text-soma-muted">{clinicName}</span>
          )}
        </div>
        {clinicSwitcher && <div className="px-3">{clinicSwitcher}</div>}
        <nav
          aria-label={menuLabel}
          className="flex flex-wrap gap-0.5 p-1 md:flex-col md:flex-nowrap"
        >
          {items.map((item) => {
            const on = item.id === current;
            return (
              <a
                key={item.id}
                href={item.href}
                aria-current={on ? 'page' : undefined}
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
        {(footer || who) && (
          <div className="flex flex-col gap-1 px-2 md:mt-auto">
            {footer}
            {who && (
              <span className="hidden px-1 text-soma-sm text-soma-muted md:block">{who}</span>
            )}
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
