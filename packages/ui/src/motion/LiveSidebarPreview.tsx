import { cn } from '../utils/cn';

export interface SidebarPreviewItem {
  id: string;
  label: string;
  enabled: boolean;
  active?: boolean;
  core?: boolean;
}

export interface LiveSidebarPreviewProps {
  items: ReadonlyArray<SidebarPreviewItem>;
  title?: string;
  subtitle?: string;
  className?: string;
}

export function LiveSidebarPreview({
  items,
  title = 'Live Clinic Sidebar Preview',
  subtitle = 'Updates as you flip switches',
  className,
}: LiveSidebarPreviewProps) {
  const visibleItems = items.filter((item) => item.enabled);

  return (
    <aside
      aria-label={title}
      className={cn(
        'bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg flex flex-col gap-gutter-md shadow-card',
        className,
      )}
    >
      <div>
        <h3 className="font-title text-title-md text-light-on-surface">{title}</h3>
        <p className="font-body text-body-sm text-light-on-surface-variant">{subtitle}</p>
      </div>

      <nav
        aria-label="Preview navigation"
        className="bg-light-surface-container-low border border-light-outline-variant rounded-lg p-gutter-sm flex flex-col gap-gutter-xs"
      >
        {visibleItems.map((item) => (
          <div
            key={item.id}
            data-dock-item={item.id}
            className={cn(
              'px-gutter-sm py-gutter-xs rounded font-label text-label-sm anim-surface-enter',
              item.active
                ? 'bg-light-primary-container text-light-on-primary-container'
                : item.core
                  ? 'bg-light-surface text-light-on-surface-variant'
                  : 'bg-light-surface text-light-on-surface',
            )}
          >
            {item.label}
          </div>
        ))}
      </nav>
    </aside>
  );
}
