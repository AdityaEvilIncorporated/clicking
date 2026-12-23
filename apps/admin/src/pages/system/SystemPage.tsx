import { useState } from 'react';
import { AdminKpiSkeleton, cn } from '@clinic-os/ui';
import { AlertTriangle, ShieldCheck } from 'lucide-react';
import type {
  AdminAiOpsResponse,
  AdminDrugsResponse,
  AdminIntegrationsResponse,
} from '../../lib/admin-api';
import { AiOpsTab } from './AiOpsTab';
import { DrugMasterTab } from './DrugMasterTab';
import { HealthTab } from './HealthTab';
import { IntegrationsTab } from './IntegrationsTab';
import { useAiOps } from './use-ai-ops';
import { useDrugMaster } from './use-drug-master';
import { useIntegrations } from './use-integrations';

export interface SystemPageProps {
  initialData?: AdminIntegrationsResponse;
  initialAiOps?: AdminAiOpsResponse;
  initialDrugs?: AdminDrugsResponse;
}

type SystemTab = 'integrations' | 'ai' | 'drug' | 'health';

export function SystemPage({ initialData, initialAiOps, initialDrugs }: SystemPageProps) {
  const [tab, setTab] = useState<SystemTab>('integrations');
  const integrations = useIntegrations(initialData);
  const aiOpsState = useAiOps(tab === 'ai' || tab === 'health', initialAiOps);
  const drugMaster = useDrugMaster(tab === 'drug', initialDrugs);
  const { data, drafts, loading, error } = integrations;

  return (
    <div className="flex-1 p-gutter-xl max-w-6xl mx-auto w-full flex flex-col gap-gutter-xl">
      <header className="flex flex-wrap items-center justify-between gap-gutter-md">
        <div>
          <h1 className="font-headline text-headline-lg text-light-on-surface">
            System, AI Ops &amp; Integrations
          </h1>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            No-code India-resident provider switchboard, data mode guard, and platform audit trail.
          </p>
        </div>

        {data && (
          <div
            data-testid="data-mode-pill"
            className={cn(
              'px-gutter-md py-gutter-xs rounded-full font-label text-label-sm inline-flex items-center gap-gutter-xs border',
              data.data_mode === 'real'
                ? 'bg-safety-green-bg text-on-safety-green-bg border-safety-green/30'
                : 'bg-safety-amber-bg text-on-safety-amber-bg border-safety-amber/30',
            )}
          >
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            <span>
              {data.data_mode === 'real' ? 'Real Patient Mode · India-Only' : 'Synthetic Mode'}
            </span>
          </div>
        )}
      </header>

      {/* Stitch b6 Crisp Tabs */}
      <div className="border-b border-light-outline-variant flex items-center gap-gutter-lg">
        {(
          [
            { id: 'integrations', label: 'Integrations' },
            { id: 'ai', label: 'AI Operations' },
            { id: 'drug', label: 'Indian Drug Master' },
            { id: 'health', label: 'System Health & Audit' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={cn(
              'pb-gutter-sm border-b-2 font-label text-label-lg transition-colors duration-state-change',
              tab === t.id
                ? 'border-light-primary text-light-primary'
                : 'border-transparent text-light-on-surface-variant hover:text-light-on-surface',
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div
          role="alert"
          className="px-gutter-md py-gutter-sm rounded-lg bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm flex items-center gap-gutter-xs"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {loading && !data ? (
        <AdminKpiSkeleton cards={3} />
      ) : data && drafts ? (
        <>
          {tab === 'integrations' && (
            <IntegrationsTab data={data} drafts={drafts} integrations={integrations} />
          )}
          {tab === 'ai' && <AiOpsTab data={data} aiOpsState={aiOpsState} />}
          {tab === 'drug' && <DrugMasterTab drugMaster={drugMaster} />}
          {tab === 'health' && <HealthTab data={data} aiOps={aiOpsState.aiOps} />}
        </>
      ) : null}
    </div>
  );
}
