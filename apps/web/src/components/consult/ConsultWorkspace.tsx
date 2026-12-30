import { Dialog, FilledButton, MessageLine, SelectField, WordAction } from '@clinic-os/ui';
import { useEffect, useState, type ReactNode } from 'react';
import type { PreviewLanguage } from '../../consult/rx-text';
import { RxPdfSaves } from '../../consult/RxPdfSaves';
import { useConsultDraft } from '../../consult/useConsultDraft';
import {
  reassignEncounterDoctor,
  type ConsultQueueItemDto,
  type ConsultWorkspaceDto,
} from '../../lib/consult-api';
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
  const [referOpen, setReferOpen] = useState(false);
  const [referDoctorId, setReferDoctorId] = useState(initial.encounter.doctor_id ?? '');
  const [referBusy, setReferBusy] = useState(false);
  const [referError, setReferError] = useState<string | null>(null);
  const [referSaved, setReferSaved] = useState<string | null>(null);
  const [lang, setLang] = useState<PreviewLanguage>('en');
  const [recording, setRecording] = useState<VoicePhase>('idle');
  const [dictating, setDictating] = useState<VoicePhase>('idle');
  const clinicDoctors = workspace.doctors ?? [];
  const canRefer =
    clinicDoctors.some((d) => d.id !== workspace.encounter.doctor_id) &&
    // A running recording belongs to this visit's doctor.
    recording === 'idle' &&
    dictating === 'idle' &&
    workspace.encounter.status !== 'completed' &&
    workspace.encounter.status !== 'cancelled';

  const submitRefer = async () => {
    if (!referDoctorId) return;
    setReferBusy(true);
    setReferError(null);
    try {
      const updated = await reassignEncounterDoctor(workspace.encounter.id, referDoctorId);
      setReferOpen(false);
      setReferSaved(
        updated.doctor_name
          ? `Assigned to ${updated.doctor_name}${updated.doctor_cabin ? ` (${updated.doctor_cabin})` : ''}.`
          : 'Doctor reassigned.',
      );
      onApproved();
    } catch (err) {
      setReferError(err instanceof Error ? err.message : 'Could not reassign doctor.');
    } finally {
      setReferBusy(false);
    }
  };

  const voice = recording !== 'idle' ? recording : dictating;
  const busy = voice !== 'idle' || draft.settling;
  const readOnly = initial.from_this_computer === true;
  const blocked = readOnly
    ? 'You can approve when the internet is back'
    : voice === 'recording'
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
        onOpenRecord={() => onNavigate(`/patients/${workspace.patient.id}`)}
        {...(canRefer
          ? {
              onReferDoctor: () => {
                setReferError(null);
                setReferDoctorId(
                  clinicDoctors.find((d) => d.id !== workspace.encounter.doctor_id)?.id ??
                    clinicDoctors[0]?.id ??
                    '',
                );
                setReferOpen(true);
              },
            }
          : {})}
        queueButton={queueButton}
      />
      {referSaved && (
        <div className="px-6 pt-2 print:hidden">
          <MessageLine tone="info" lead={referSaved} />
        </div>
      )}
      {queuePanel}
      {referOpen && (
        <Dialog
          open
          title="Assign another doctor"
          onClose={() => {
            if (!referBusy) setReferOpen(false);
          }}
          actions={
            <>
              <WordAction disabled={referBusy} onClick={() => setReferOpen(false)}>
                Cancel
              </WordAction>
              <FilledButton
                busy={referBusy}
                busyLabel="Saving…"
                disabled={!referDoctorId}
                onClick={() => void submitRefer()}
              >
                Assign doctor
              </FilledButton>
            </>
          }
        >
          <div className="flex flex-col gap-3">
            <SelectField
              label="Doctor"
              value={referDoctorId}
              onChange={(e) => setReferDoctorId(e.target.value)}
            >
              {clinicDoctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {[d.name, d.specialty, d.cabin].filter(Boolean).join(' · ')}
                </option>
              ))}
            </SelectField>
            {referError && <MessageLine tone="danger" lead={referError} />}
          </div>
        </Dialog>
      )}
      {vitalsOpen && (
        <VitalsPanel
          workspace={workspace}
          onSave={draft.saveVitals}
          onClose={() => setVitalsOpen(false)}
        />
      )}
      {readOnly && (
        <MessageLine lead="This patient is shown from this computer." className="print:hidden">
          You can read the visit. Write on paper, or here when the internet is back.
        </MessageLine>
      )}
      <main className={COLUMNS}>
        <section
          aria-label="Consultation notes and prescription"
          className="flex min-w-0 flex-col gap-4 bg-white px-6 py-4 print:hidden"
        >
          <fieldset disabled={readOnly} className="contents">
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
          </fieldset>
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
          busy={busy || readOnly}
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
