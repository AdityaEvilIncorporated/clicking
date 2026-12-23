import { cn } from '@clinic-os/ui';
import type { AdminCatalogResponse } from '../../lib/admin-api';
import { TIER_BADGE } from './tier-badge';

export interface DocksTabProps {
  data: AdminCatalogResponse;
}

export function DocksTab({ data }: DocksTabProps) {
  return (
    <section
      data-testid="catalog-docks-overview"
      className="bg-light-surface border border-light-outline-variant rounded-xl overflow-hidden shadow-card"
    >
      <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant flex flex-wrap items-center justify-between gap-gutter-sm">
        <p className="font-title text-title-md text-light-on-surface">
          {data.docks.length} Pre-Coded Docks · Tier &amp; Plan Coverage
        </p>
        <div className="flex items-center gap-gutter-xs font-mono text-mono-sm">
          {(['mvp', 'v1', 'v2', 'shell'] as const).map((tier) => (
            <span
              key={tier}
              className={cn('px-gutter-sm py-0.5 rounded uppercase', TIER_BADGE[tier].className)}
            >
              {tier}: {data.docks.filter((d) => d.tier === tier).length}
            </span>
          ))}
        </div>
      </div>
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="border-b border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface-variant">
            <th className="py-gutter-sm px-gutter-lg">Dock</th>
            <th className="py-gutter-sm px-gutter-md">Tier</th>
            <th className="py-gutter-sm px-gutter-md">Description</th>
            <th className="py-gutter-sm px-gutter-lg text-right">Plans</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-light-outline-variant font-body text-body-sm tabular-nums">
          {data.docks.map((dock) => {
            const tierStyle = TIER_BADGE[dock.tier];
            return (
              <tr key={dock.id}>
                <td className="py-gutter-md px-gutter-lg">
                  <p className="font-label text-label-lg text-light-on-surface">{dock.name}</p>
                  <p className="font-mono text-mono-sm text-light-on-surface-variant">{dock.id}</p>
                </td>
                <td className="py-gutter-md px-gutter-md">
                  <span
                    className={cn(
                      'px-gutter-sm py-0.5 rounded font-mono text-mono-sm uppercase',
                      tierStyle.className,
                    )}
                  >
                    {tierStyle.label}
                  </span>
                </td>
                <td className="py-gutter-md px-gutter-md text-light-on-surface-variant">
                  {dock.description}
                </td>
                <td className="py-gutter-md px-gutter-lg text-right font-mono text-mono-sm text-light-on-surface">
                  {dock.plan_count} / {data.plans.length}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
