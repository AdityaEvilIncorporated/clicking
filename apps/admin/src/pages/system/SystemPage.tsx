import { useState } from 'react';
import { MessageLine, SkeletonRows, Tabs } from '@clinic-os/ui';
import { Problem } from '../../components/bits';
import { SomaPage } from '../../components/SomaPage';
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
    <SomaPage
      title="AI and connections"
      intro="Which providers are used, and whether real patient data is allowed."
    >
      {data && (
        <div data-testid="data-mode-pill">
          <MessageLine
            tone={data.data_mode === 'real' ? 'info' : 'warn'}
            lead={data.data_mode === 'real' ? 'Real patient data.' : 'Test data only.'}
          >
            {data.data_mode === 'real'
              ? 'Only providers in India are used.'
              : 'Do not enter real patients.'}
          </MessageLine>
        </div>
      )}
      <Problem text={error} />

      {loading && !data ? (
        <SkeletonRows label="Loading the connections" rows={5} />
      ) : data && drafts ? (
        <Tabs
          label="AI and connections"
          value={tab}
          onChange={setTab}
          tabs={[
            {
              id: 'integrations',
              label: 'Connections',
              content: <IntegrationsTab data={data} drafts={drafts} integrations={integrations} />,
            },
            {
              id: 'ai',
              label: 'Voice tests',
              content: <AiOpsTab data={data} aiOpsState={aiOpsState} />,
            },
            { id: 'drug', label: 'Medicines', content: <DrugMasterTab drugMaster={drugMaster} /> },
            {
              id: 'health',
              label: 'Health',
              content: <HealthTab data={data} aiOps={aiOpsState.aiOps} />,
            },
          ]}
        />
      ) : null}
    </SomaPage>
  );
}
