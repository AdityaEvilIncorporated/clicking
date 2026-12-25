import { useState } from 'react';
import { cn, Logo, WordAction } from '@clinic-os/ui';
import { LEVEL_WORDS, useAdminLevel } from '../lib/admin-level';
import { sectionsFor } from '../sections';
import type { AdminInitialData } from '../sections/types';

export interface AdminSidebarProps {
  /** Key of the open section. */
  active: string | undefined;
  initial: AdminInitialData;
  onNavigate: (path: string) => void;
  onSignOut: () => void;
}

/** At the side on a computer. On a phone it is a top bar, with the list behind "Menu". */
export function AdminSidebar({ active, initial, onNavigate, onSignOut }: AdminSidebarProps) {
  const level = useAdminLevel();
  const [open, setOpen] = useState(false);
  return (
    <aside
      aria-label="Admin navigation"
      className="flex flex-col gap-2 bg-soma-side px-2.5 py-3 md:w-48 md:shrink-0 md:py-4"
    >
      <div className="flex items-center justify-between gap-3 px-3 md:flex-col md:items-start md:gap-0">
        <div className="flex items-baseline gap-3">
          <Logo />
          <span className="text-soma-sm text-soma-muted">Admin</span>
        </div>
        <WordAction
          className="md:hidden"
          aria-expanded={open}
          aria-controls="admin-menu"
          onClick={() => setOpen(!open)}
        >
          Menu
        </WordAction>
      </div>

      <div
        id="admin-menu"
        className={cn('flex-1 flex-col gap-2 md:flex', open ? 'flex' : 'hidden')}
      >
        <nav aria-label="Main" className="flex flex-col gap-0.5">
          {sectionsFor(level).map((item) => {
            const on = active === item.key;
            const waiting = item.badge?.(initial) ?? 0;
            return (
              <a
                key={item.key}
                href={item.path}
                aria-current={on ? 'page' : undefined}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                  e.preventDefault();
                  setOpen(false);
                  onNavigate(item.path);
                }}
                className={cn(
                  'flex min-h-[44px] items-center px-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-soma-pen md:min-h-[40px]',
                  on ? 'font-bold text-soma-pen' : 'text-soma-ink',
                )}
              >
                {item.label}
                {waiting > 0 && ` (${waiting})`}
              </a>
            );
          })}
        </nav>
        <div className="mt-auto flex flex-col items-start px-3 text-soma-sm text-soma-muted">
          <span>{LEVEL_WORDS[level].name}</span>
          <WordAction onClick={onSignOut}>Sign out</WordAction>
        </div>
      </div>
    </aside>
  );
}
