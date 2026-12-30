import { useState, type MouseEvent, type ReactNode } from 'react';
import { cn } from '../utils/cn';
import { Logo } from './Logo';
import { WordAction } from './Button';
import { useGlidingMark, usePageArrival } from './motion';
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

/** Page frame: the menu is at the side on a computer and behind the word Menu on a phone. */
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
  const [menuOpen, setMenuOpen] = useState(false);
  const nav = useGlidingMark<HTMLElement>(items.some((i) => i.id === current) ? current : null);
  const page = usePageArrival<HTMLDivElement>(current);
  const go = (event: MouseEvent<HTMLElement>) => {
    const href = onNavigate ? pageOf(event) : null;
    if (href === null) return;
    event.preventDefault();
    setMenuOpen(false);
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
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 bg-soma-side px-2.5 py-2 md:sticky md:top-0 md:h-screen md:w-44 md:shrink-0 md:flex-col md:flex-nowrap md:items-stretch md:gap-2 md:overflow-y-auto md:py-4 print:hidden">
        <div className="mr-auto flex flex-wrap items-baseline gap-x-3 px-3 md:mr-0">
          <Logo />
          {clinicName && !clinicSwitcher && (
            <span className={cn('text-soma-sm text-soma-muted md:inline', !menuOpen && 'hidden')}>
              {clinicName}
            </span>
          )}
        </div>
        {clinicSwitcher && (
          <div className={cn('w-full px-3 md:block', menuOpen ? 'order-1' : 'hidden')}>
            {clinicSwitcher}
          </div>
        )}
        {/* On a phone the closed menu shows only where the person is. */}
        <nav
          ref={nav}
          aria-label={menuLabel}
          className={cn(
            'gap-0.5 p-1 md:flex md:flex-col',
            menuOpen && 'soma-in order-2 grid w-full grid-cols-2',
          )}
        >
          {items.map((item) => {
            const on = item.id === current;
            return (
              <a
                key={item.id}
                href={item.href}
                aria-current={on ? 'page' : undefined}
                data-mark-of={item.id}
                className={cn(
                  'relative shrink-0 items-center whitespace-nowrap px-2 md:flex',
                  on || menuOpen ? 'flex' : 'hidden',
                  on ? 'font-bold text-soma-pen' : 'text-soma-ink',
                  controlHeight,
                  focusRing,
                )}
              >
                {on && <span data-mark aria-hidden="true" className="absolute inset-0 bg-white" />}
                <span className="relative">{item.label}</span>
              </a>
            );
          })}
        </nav>
        <WordAction
          aria-expanded={menuOpen}
          className="px-2 md:hidden"
          onClick={() => setMenuOpen(!menuOpen)}
        >
          {menuOpen ? 'Close' : 'Menu'}
        </WordAction>
        {(footer || who) && (
          <div
            className={cn(
              'w-full flex-col gap-1 px-2 md:mt-auto md:flex',
              menuOpen ? 'order-3 flex' : 'hidden',
            )}
          >
            {footer}
            {who && (
              <span className="hidden px-1 text-soma-sm text-soma-muted md:block">{who}</span>
            )}
          </div>
        )}
      </div>
      <div ref={page} className="flex min-w-0 flex-1 flex-col">
        {children}
      </div>
    </div>
  );
}
