import { cn } from '@clinic-os/ui';
import { Check } from 'lucide-react';
import {
  formatInrPaise,
  type AdminCatalogDock,
  type AdminCatalogPlan,
  type AdminCatalogResponse,
} from '../../lib/admin-api';
import { TIER_BADGE } from './tier-badge';

export interface MatrixTabProps {
  data: AdminCatalogResponse;
  busyCell: string | null;
  onToggleCell: (plan: AdminCatalogPlan, dock: AdminCatalogDock) => Promise<void>;
}

export function MatrixTab({ data, busyCell, onToggleCell }: MatrixTabProps) {
  return (
    <section
      data-testid="catalog-matrix"
      className="bg-light-surface border border-light-outline-variant rounded-xl overflow-x-auto shadow-card"
    >
      {data.plans.length === 0 || data.docks.length === 0 ? (
        <div className="p-gutter-xl text-center font-body text-body-sm text-light-on-surface-variant">
          No plans or docks configured yet. Create a plan to populate the entitlement matrix.
        </div>
      ) : (
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface-variant">
              <th className="py-gutter-sm px-gutter-lg min-w-[220px]">Dock</th>
              {data.plans.map((p) => (
                <th key={p.id} className="py-gutter-sm px-gutter-md text-center min-w-[130px]">
                  <p className="text-light-on-surface font-label text-label-sm">{p.name}</p>
                  <p className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                    {formatInrPaise(p.monthly_price_paise)}/mo
                  </p>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-light-outline-variant font-body text-body-sm">
            {data.docks.map((dock) => {
              const tierStyle = TIER_BADGE[dock.tier];
              return (
                <tr key={dock.id}>
                  <td className="py-gutter-md px-gutter-lg">
                    <div className="flex items-center gap-gutter-sm">
                      <span className="font-label text-label-lg text-light-on-surface">
                        {dock.name}
                      </span>
                      <span
                        className={cn(
                          'px-1.5 py-0.5 rounded font-mono text-mono-sm uppercase',
                          tierStyle.className,
                        )}
                      >
                        {tierStyle.label}
                      </span>
                    </div>
                    <p className="font-mono text-mono-sm text-light-on-surface-variant">
                      {dock.id}
                    </p>
                  </td>
                  {data.plans.map((plan) => {
                    const included = plan.dock_ids.includes(dock.id);
                    const cellKey = `${plan.id}:${dock.id}`;
                    const isBusy = busyCell === cellKey;
                    return (
                      <td key={cellKey} className="py-gutter-md px-gutter-md text-center">
                        <button
                          type="button"
                          data-testid={`matrix-cell-${plan.key}-${dock.id}`}
                          aria-pressed={included}
                          aria-label={`${dock.name} in ${plan.name}: ${included ? 'Included' : 'OFF'}`}
                          disabled={isBusy}
                          onClick={() => void onToggleCell(plan, dock)}
                          className={cn(
                            'min-w-[88px] px-gutter-sm py-gutter-xs rounded font-label text-label-sm inline-flex items-center justify-center gap-1 transition-colors duration-state-change disabled:opacity-60',
                            included
                              ? 'bg-safety-green-bg text-on-safety-green-bg hover:bg-safety-green-bg/80'
                              : 'bg-light-surface-container text-light-on-surface-variant hover:bg-light-surface-container-high',
                          )}
                        >
                          {included && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                          <span>{isBusy ? 'Saving…' : included ? 'Included' : 'OFF'}</span>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
