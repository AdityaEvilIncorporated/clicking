import { ClipboardList, Settings, Stethoscope, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { Frame, OfflineHairlineBar, OfflineMessage, cn } from '@clinic-os/ui';

export type ClinicRailSection = 'reception' | 'patients' | 'consult' | 'settings';

export interface ClinicChromeProps {
  active: ClinicRailSection;
  clinicName?: string;
  subtitle?: string;
  offline?: boolean;
  onNavigate?: (path: string) => void;
  headerLeft?: ReactNode;
  headerRight?: ReactNode;
  children: ReactNode;
  /** 'soma' once a screen has moved to the new look (docs/DESIGN.md). */
  look?: 'soma';
  /** Extra classes for the Soma page frame. */
  frameClassName?: string;
}

const SOMA_LABELS: Record<ClinicRailSection, string> = {
  reception: 'Front desk',
  patients: 'Patients',
  consult: 'Consultation',
  settings: 'Settings',
};

const RAIL_ITEMS: readonly {
  id: ClinicRailSection;
  label: string;
  path: string;
  Icon: typeof ClipboardList;
  bottom?: boolean;
}[] = [
  { id: 'reception', label: 'Front Desk', path: '/reception', Icon: ClipboardList },
  { id: 'patients', label: 'Patients', path: '/patients', Icon: Users },
  { id: 'consult', label: 'Consult', path: '/consult', Icon: Stethoscope },
  { id: 'settings', label: 'Settings', path: '/settings', Icon: Settings, bottom: true },
];

export function ClinicChrome({
  active,
  clinicName = 'Clinic OS',
  subtitle,
  offline = false,
  onNavigate,
  headerLeft,
  headerRight,
  children,
  look,
  frameClassName,
}: ClinicChromeProps) {
  const go = (path: string) => {
    if (onNavigate) {
      onNavigate(path);
      return;
    }
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  };

  if (look === 'soma') {
    return (
      <Frame
        items={RAIL_ITEMS.map(({ id, path }) => ({ id, label: SOMA_LABELS[id], href: path }))}
        current={active}
        {...(clinicName === 'Clinic OS' ? {} : { clinicName })}
        {...(subtitle ? { who: subtitle } : {})}
        onNavigate={go}
        menuLabel="Primary clinic navigation"
        {...(frameClassName ? { className: frameClassName } : {})}
      >
        <OfflineMessage offline={offline} />
        {(headerLeft || headerRight) && (
          <div className="flex flex-wrap items-center justify-between gap-gutter-md px-gutter-xl pt-gutter-lg print:hidden">
            <div className="min-w-0">{headerLeft}</div>
            <div className="flex items-center gap-gutter-md">{headerRight}</div>
          </div>
        )}
        {children}
      </Frame>
    );
  }

  return (
    <div className="min-h-screen bg-light-background text-light-on-background font-body flex flex-col">
      <OfflineHairlineBar offline={offline} />

      <header className="h-[52px] bg-light-surface border-b border-light-outline-variant px-gutter-xl flex items-center justify-between sticky top-0 z-30 print:hidden">
        <div className="flex items-center gap-gutter-lg min-w-0">
          <div className="flex items-center gap-gutter-sm shrink-0">
            <div className="w-7 h-7 rounded bg-light-primary text-light-on-primary flex items-center justify-center font-headline text-label-lg">
              C
            </div>
            <span className="font-title text-title-md text-light-on-surface">
              {clinicName}
              {subtitle ? ` · ${subtitle}` : ''}
            </span>
          </div>
          {headerLeft}
        </div>
        {headerRight ? <div className="flex items-center gap-gutter-md">{headerRight}</div> : null}
      </header>

      <div className="flex-1 flex min-h-0">
        <nav
          aria-label="Primary clinic navigation"
          className="w-16 bg-light-surface border-r border-light-outline-variant flex flex-col items-center py-gutter-lg gap-gutter-md shrink-0 print:hidden"
        >
          {RAIL_ITEMS.map(({ id, label, path, Icon, bottom }) => {
            const isActive = id === active;
            return (
              <a
                key={id}
                href={path}
                title={label}
                aria-label={label}
                aria-current={isActive ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  go(path);
                }}
                className={cn(
                  'w-11 h-11 rounded flex items-center justify-center transition-colors duration-state-change',
                  bottom && 'mt-auto',
                  isActive
                    ? 'bg-light-primary-container text-light-on-primary-container'
                    : 'text-light-on-surface-variant hover:bg-light-surface-container',
                )}
              >
                <Icon className="w-5 h-5" aria-hidden="true" />
              </a>
            );
          })}
        </nav>

        <div className="flex-1 min-w-0 flex flex-col">{children}</div>
      </div>
    </div>
  );
}
