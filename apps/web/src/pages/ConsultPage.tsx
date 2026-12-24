import { DockProvider } from '@clinic-os/dock-sdk/react';
import { WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useState } from 'react';
import { ClinicChrome } from '../components/ClinicChrome';
import { ConsultEmpty, ConsultFailed, ConsultLoading } from '../components/consult/ConsultStates';
import { ConsultWorkspace } from '../components/consult/ConsultWorkspace';
import { QueueButton, QueuePanel } from '../components/consult/QueuePanel';
import {
  useConsultDocks,
  useConsultLoad,
  useConsultQueue,
  useOffline,
} from '../consult/useConsultPage';
import { useClinicRole } from '../lib/clinic-menu';
import { webDocks } from '../docks.gen';
import type { ConsultQueueItemDto, ConsultWorkspaceDto } from '../lib/consult-api';

export interface ConsultPageProps {
  encounterId?: string | null;
  onNavigate?: (path: string) => void;
  enabledDocks?: readonly string[];
  /** Optional preloaded state for isolated SSR / unit tests. */
  initialWorkspace?: ConsultWorkspaceDto | null;
  initialQueue?: ConsultQueueItemDto[];
}

/** Reception has no consultation; the server refuses it too. */
export function ConsultPage(props: ConsultPageProps) {
  if (useClinicRole() !== 'receptionist') return <Consultation {...props} />;
  return (
    <main className="flex min-h-screen flex-col items-start bg-white p-5 font-soma text-soma-md text-soma-ink">
      <p className="text-soma-lg">This page is for the doctor.</p>
      <WordAction onClick={() => props.onNavigate?.('/reception')}>
        Back to the front desk
      </WordAction>
    </main>
  );
}

function Consultation({
  encounterId = null,
  onNavigate,
  enabledDocks,
  initialWorkspace,
  initialQueue,
}: ConsultPageProps) {
  const preloaded = initialWorkspace !== undefined;
  const { load, retry } = useConsultLoad(encounterId, initialWorkspace);
  const { items, refresh } = useConsultQueue(encounterId, initialQueue, preloaded);
  const docks = useConsultDocks(enabledDocks, preloaded);
  const offline = useOffline();
  const [queueOpen, setQueueOpen] = useState(false);

  const navigate = useCallback(
    (path: string) => {
      if (onNavigate) {
        onNavigate(path);
        return;
      }
      window.history.pushState({}, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    },
    [onNavigate],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        navigate('/patients');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate]);

  const workspace = load.state === 'ready' ? load.workspace : null;
  const activeId = workspace?.encounter.id ?? null;
  const waiting = items.filter((q) => q.status === 'waiting' || q.status === 'in_consult');

  const queueButton = (
    <QueueButton
      count={waiting.length}
      open={queueOpen}
      onToggle={() => setQueueOpen(!queueOpen)}
    />
  );
  const queuePanel = queueOpen ? (
    <QueuePanel
      items={items}
      activeId={activeId}
      onClose={() => setQueueOpen(false)}
      onOpen={(id) => {
        setQueueOpen(false);
        navigate(`/consult/${id}`);
      }}
    />
  ) : null;

  const content = (
    <ClinicChrome
      look="soma"
      active="consult"
      offline={offline}
      onNavigate={navigate}
      {...(workspace
        ? { clinicName: workspace.clinic.name, subtitle: workspace.clinic.doctor_name }
        : {})}
    >
      {load.state === 'loading' && (
        <ConsultLoading queueButton={queueButton} queuePanel={queuePanel} />
      )}
      {load.state === 'failed' && (
        <ConsultFailed
          message={load.message}
          onRetry={retry}
          queueButton={queueButton}
          queuePanel={queuePanel}
        />
      )}
      {load.state === 'ready' && !workspace && (
        <ConsultEmpty
          onFrontDesk={() => navigate('/reception')}
          queueButton={queueButton}
          queuePanel={queuePanel}
        />
      )}
      {workspace && (
        // Keyed on the visit: nothing of one patient can survive into the next.
        <ConsultWorkspace
          key={workspace.encounter.id}
          initial={workspace}
          nextPatient={waiting.find((q) => q.encounter_id !== activeId) ?? null}
          canRepeatFromDock={docks.includes('quick-dictate')}
          hasTemplates={docks.includes('templates-formulary')}
          hasMore={webDocks.some(
            (d) => docks.includes(d.manifest.id) && d.slots['consult.actions'] !== undefined,
          )}
          onApproved={refresh}
          onNavigate={navigate}
          queueButton={queueButton}
          queuePanel={queuePanel}
        />
      )}
    </ClinicChrome>
  );

  if (enabledDocks !== undefined || !preloaded) {
    return (
      <DockProvider docks={webDocks} enabled={docks}>
        {content}
      </DockProvider>
    );
  }
  return content;
}
