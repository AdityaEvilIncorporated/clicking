import { useAsOf, useBackOnline, useOffline } from '@clinic-os/offline/react';
import { DockProvider } from '@clinic-os/dock-sdk/react';
import { MessageLine, OfflineMessage } from '@clinic-os/ui';
import { useCallback, useEffect, useState } from 'react';
import { NotYourPage } from '../components/NotYourPage';
import { ConsultEmpty, ConsultFailed, ConsultLoading } from '../components/consult/ConsultStates';
import { ConsultWorkspace } from '../components/consult/ConsultWorkspace';
import { QueueButton, QueuePanel } from '../components/consult/QueuePanel';
import {
  useConsultDocks,
  useConsultLoad,
  useConsultQueue,
  useOthersUnsaved,
  useQueueNews,
} from '../consult/useConsultPage';
import { useClinicRole } from '../lib/clinic-menu';
import { webDocks } from '../docks.gen';
import {
  callInPatient,
  type ConsultQueueItemDto,
  type ConsultWorkspaceDto,
} from '../lib/consult-api';

export interface ConsultPageProps {
  encounterId?: string | null;
  onNavigate?: (path: string) => void;
  enabledDocks?: readonly string[];
  /** False for a doctor whom the owner has not let work at the front desk. */
  atFrontDesk?: boolean;
  /** Optional preloaded state for isolated SSR / unit tests. */
  initialWorkspace?: ConsultWorkspaceDto | null;
  initialQueue?: ConsultQueueItemDto[];
}

/** Reception and lab staff have no consultation; the server refuses them too. */
export function ConsultPage(props: ConsultPageProps) {
  const role = useClinicRole();
  if (role === 'lab') {
    return (
      <NotYourPage
        words="This page is for the doctor."
        back="Back to the lab"
        onBack={() => props.onNavigate?.('/lab-lite')}
      />
    );
  }
  if (role !== 'receptionist') return <Consultation {...props} />;
  return (
    <NotYourPage
      words="This page is for the doctor."
      back="Back to the front desk"
      onBack={() => props.onNavigate?.('/reception')}
    />
  );
}

function Consultation({
  encounterId = null,
  onNavigate,
  enabledDocks,
  initialWorkspace,
  initialQueue,
  atFrontDesk = true,
}: ConsultPageProps) {
  const preloaded = initialWorkspace !== undefined;
  const { load, retry } = useConsultLoad(encounterId, initialWorkspace);
  const { items, refresh } = useConsultQueue(encounterId, initialQueue, preloaded);
  const docks = useConsultDocks(enabledDocks, preloaded);
  const offline = useOffline();
  const asOf = useAsOf();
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
  const othersUnsaved = useOthersUnsaved(activeId ?? encounterId);
  const waiting = items.filter((q) => q.status === 'waiting' || q.status === 'in_consult');

  // Work on an open visit stays. Only a copy, or a visit that did not open, is loaded again.
  useBackOnline(() => {
    refresh();
    if (load.state === 'failed' || !workspace || workspace.from_this_computer) retry();
  });

  const nobodyOpen = load.state === 'ready' && !workspace;
  useQueueNews(nobodyOpen && !preloaded, refresh);
  const [calling, setCalling] = useState(false);
  const [callProblem, setCallProblem] = useState<string | null>(null);
  const mine = waiting.filter((q) => !q.with_another_doctor);
  const nextUp = mine.find((q) => q.status === 'in_consult') ?? mine[0];
  const calls = nextUp?.status === 'waiting' && docks.includes('reception-queue');
  const goToNext = async () => {
    if (!nextUp) return;
    setCallProblem(null);
    if (calls) {
      setCalling(true);
      try {
        await callInPatient(nextUp.encounter_id);
      } catch {
        refresh();
        setCallProblem('Open the queue and choose the patient, or call them from the front desk.');
        return;
      } finally {
        setCalling(false);
      }
    }
    navigate(`/consult/${nextUp.encounter_id}`);
  };

  const completeConsultation = useCallback(() => {
    refresh();
    if (encounterId) {
      navigate('/consult');
    } else {
      retry();
    }
  }, [encounterId, navigate, refresh, retry]);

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
    <>
      <OfflineMessage offline={offline} asOf={asOf} />
      {othersUnsaved && (
        <MessageLine tone="warn" lead="Another patient's prescription is not saved yet.">
          Keep this page open. It is saved as soon as the connection works.
        </MessageLine>
      )}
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
          next={
            nextUp && {
              token: nextUp.token_number,
              name: nextUp.patient.full_name,
              calls,
              busy: calling,
              problem: callProblem,
              onGo: () => void goToNext(),
            }
          }
          onFrontDesk={atFrontDesk ? () => navigate('/reception') : undefined}
          queueButton={queueButton}
          queuePanel={queuePanel}
        />
      )}
      {workspace && (
        // Keyed on the visit: nothing of one patient can survive into the next.
        <ConsultWorkspace
          key={workspace.encounter.id}
          initial={workspace}
          nextPatient={mine.find((q) => q.encounter_id !== activeId) ?? null}
          canRepeatFromDock={docks.includes('quick-dictate')}
          hasTemplates={docks.includes('templates-formulary')}
          hasMore={webDocks.some(
            (d) => docks.includes(d.manifest.id) && d.slots['consult.actions'] !== undefined,
          )}
          onApproved={refresh}
          onComplete={completeConsultation}
          onNavigate={navigate}
          queueButton={queueButton}
          queuePanel={queuePanel}
        />
      )}
    </>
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
