import { LogOut } from 'lucide-react';
import { cn } from '@clinic-os/ui';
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

export function AdminSidebar({ active, initial, onNavigate, onSignOut }: AdminSidebarProps) {
  const level = useAdminLevel();
  return (
    <aside
      aria-label="Admin navigation"
      className="w-56 bg-obsidian text-dark-on-surface border-r border-dark-surface flex flex-col justify-between p-gutter-md shrink-0 min-h-screen"
    >
      <div className="flex flex-col gap-gutter-xl">
        <div className="flex items-center gap-gutter-sm px-gutter-sm pt-gutter-xs">
          <div className="w-7 h-7 rounded bg-clinical-teal text-light-on-primary flex items-center justify-center font-headline text-label-lg">
            C
          </div>
          <div>
            <p className="font-title text-label-lg text-dark-on-surface">Clinic OS</p>
            <p className="font-mono text-mono-sm text-dark-outline">{LEVEL_WORDS[level].name}</p>
          </div>
        </div>

        <nav className="flex flex-col gap-gutter-xs">
          {sectionsFor(level).map((item) => {
            const Icon = item.icon;
            const current = active === item.key;
            const badge = item.badge?.(initial) ?? 0;
            return (
              <a
                key={item.key}
                href={item.path}
                aria-current={current ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(item.path);
                }}
                className={cn(
                  'min-h-[40px] px-gutter-sm rounded-lg flex items-center justify-between font-label text-label-sm transition-colors duration-state-change',
                  current
                    ? 'bg-dark-surface text-dark-on-surface'
                    : 'text-dark-outline hover:text-dark-on-surface hover:bg-dark-surface/60',
                )}
              >
                <span className="flex items-center gap-gutter-sm">
                  <Icon className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </span>
                {badge > 0 && (
                  <span className="px-gutter-xs py-0.5 rounded bg-clinical-teal text-light-on-primary font-mono text-mono-sm tabular-nums">
                    {badge}
                  </span>
                )}
              </a>
            );
          })}
        </nav>
      </div>

      <div className="px-gutter-sm py-gutter-sm border-t border-dark-surface flex items-center justify-between gap-gutter-sm">
        <div className="flex items-center gap-gutter-sm min-w-0">
          <div className="w-8 h-8 rounded-full bg-dark-surface text-dark-on-surface flex items-center justify-center font-label text-label-sm shrink-0">
            SA
          </div>
          <div className="min-w-0">
            <p className="font-label text-label-sm text-dark-on-surface truncate">
              Founder Console
            </p>
            <p className="font-mono text-mono-sm text-dark-outline truncate">ap-south-1</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onSignOut}
          aria-label="Sign out"
          title="Sign out"
          className="p-1.5 rounded-lg text-dark-outline hover:text-dark-on-surface hover:bg-dark-surface transition-colors duration-state-change"
        >
          <LogOut className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
