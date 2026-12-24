import { DockRoute, useDockSidebar, type SidebarItem } from '@clinic-os/dock-sdk/react';
import type { ReactNode } from 'react';

/*
 * Web ports of the station: the sidebar and the main area come from dock manifests only (AGENTS
 * A1.1). Wrap in <DockProvider docks enabled> from '@clinic-os/dock-sdk/react'.
 */

export interface StationShellProps {
  /** Current path (the router owns navigation; T-009/T-010 bring the real router). */
  path: string;
  /** Rendered when no dock owns `path` (station home pages). */
  children?: ReactNode;
  renderLink?: (item: SidebarItem) => ReactNode;
  /** Docks this person has no use for: their links are left out. The server decides access. */
  hiddenDocks?: readonly string[];
}

export function StationSidebar({
  renderLink,
  hiddenDocks = [],
}: Pick<StationShellProps, 'renderLink' | 'hiddenDocks'>) {
  const items = useDockSidebar().filter((item) => !hiddenDocks.includes(item.dockId));
  return (
    <nav aria-label="Docks">
      <ul>
        {items.map((item) => (
          <li key={`${item.dockId}:${item.path}`} data-dock={item.dockId}>
            {renderLink ? renderLink(item) : <a href={item.path}>{item.label}</a>}
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function StationShell({ path, children, renderLink, hiddenDocks }: StationShellProps) {
  return (
    <div data-station-shell="">
      <StationSidebar
        {...(renderLink ? { renderLink } : {})}
        {...(hiddenDocks ? { hiddenDocks } : {})}
      />
      <main>
        <DockRoute path={path} notFound={children ?? null} />
      </main>
    </div>
  );
}
