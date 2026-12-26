import { useEffect, useState, type ReactNode } from 'react';
import type { PreviewLanguage } from '../../consult/rx-text';
import { RxPdfSaves } from '../../consult/RxPdfSaves';
import { useConsultDraft } from '../../consult/useConsultDraft';
import type { ConsultQueueItemDto, ConsultWorkspaceDto } from '../../lib/consult-api';
import { ActionRow, type VoicePhase } from './ActionRow';
import { ApproveBar } from './ApproveBar';
import { COLUMNS } from './ConsultStates';
import { MedicineList } from './MedicineList';
import { PlanFields, ProblemFields } from './NotesFields';
import { PatientBand, VitalsPanel } from './PatientBand';
import { RxPane } from './RxPane';

export interface ConsultWorkspaceProps {
  initial: ConsultWorkspaceDto;
  nextPatient: ConsultQueueItemDto | null;
  canRepeatFromDock: boolean;
  hasMore: boolean;
  hasTemplates: boolean;
  onApproved: () => void;
  onComplete?: () => void;
  onNavigate: (path: string) => void;
  queueButton: ReactNode;
  queuePanel: ReactNode;
}

/** One open visit. The page mounts a new one for every patient. */
export function ConsultWorkspace({
  initial,
  nextPatient,
  canRepeatFromDock,
  hasMore,
  hasTemplates,
  onApproved,
  onComplete,
  onNavigate,
  queueButton,
  queuePanel,
}: ConsultWorkspaceProps) {
  const draft = useConsultDraft(initial, { canRepeatFromDock, onApproved });
  const { workspace, rx, approve } = draft;
  const [vitalsOpen, setVitalsOpen] = useState(false);
  const [lang, setLang] = useState<PreviewLanguage>('en');
  const [recording, setRecording] = useState<VoicePhase>('idle');
  const [dictating, setDictating] = useState<VoicePhase>('idle');

  const voice = recording !== 'idle' ? recording : dictating;
  const busy = voice !== 'idle' || draft.settling;
  const blocked =
    voice === 'recording'
      ? 'You can approve after the recording'
      : voice === 'writing'
        ? 'Writing the prescription'
        : draft.settling
          ? 'Checking the medicines'
          : draft.blocked;
  const canApprove = !blocked && !draft.approving && !draft.approved;

  // Approved just now, or a visit reopened after approval. Any edit replaces `rx`, so it ends both.
  const saved = workspace.prescription;
  const paperApproved =
    draft.approved !== null || (saved.status === 'approved' && rx === saved.structured_rx);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key !== 'Enter' || !canApprove) return;
      e.preventDefault();
      void approve();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canApprove, approve]);

  const notes = { rx, serial: draft.draftSerial, onEdit: draft.editRx };
  return (
    <>
      <PatientBand
        workspace={workspace}
        vitalsOpen={vitalsOpen}
        onToggleVitals={() => setVitalsOpen(!vitalsOpen)}
        queueButton={queueButton}
      />
      {queuePanel}
      {vitalsOpen && (
        <VitalsPanel
          workspace={workspace}
          onSave={draft.saveVitals}
          onClose={() => setVitalsOpen(false)}
        />
      )}
      <main className={COLUMNS}>
        <section
          aria-label="Consultation notes and prescription"
          className="flex min-w-0 flex-col gap-4 bg-white px-6 py-4 print:hidden"
        >
          <ActionRow
            draft={draft}
            recording={recording}
            dictating={dictating}
            onRecording={setRecording}
            onDictating={setDictating}
            hasMore={hasMore}
            hasTemplates={hasTemplates}
            hasDictation={canRepeatFromDock}
          />
          <ProblemFields {...notes} />
          {rx.prior_meds_mentioned_not_prescribed.length > 0 && (
            <p className="text-soma-muted">
              {`Mentioned as prior meds (not prescribed): ${rx.prior_meds_mentioned_not_prescribed
                .map((p) => p.name)
                .join(', ')}`}
            </p>
          )}
          <MedicineList draft={draft} />
          <PlanFields {...notes} />
        </section>
        <RxPane
          workspace={workspace}
          rx={rx}
          lang={lang}
          approved={paperApproved}
          letterhead={
            (paperApproved && !draft.approved && saved.letterhead) || workspace.clinic.letterhead
          }
          approver={draft.approved?.prescription.approver ?? saved.approver}
          onLang={setLang}
          onRepeat={draft.repeatPast}
          busy={busy}
        />
      </main>
      <RxPdfSaves workspace={workspace} approved={draft.approved} language={lang} />
      <ApproveBar
        draft={draft}
        blocked={blocked}
        waiting={busy}
        lang={lang}
        nextPatient={nextPatient}
        onComplete={onComplete ?? (() => onNavigate('/consult'))}
        onNavigate={onNavigate}
      />
    </>
  );
}
