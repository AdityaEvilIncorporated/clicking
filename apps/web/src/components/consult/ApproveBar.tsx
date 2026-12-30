import { DockSlot } from '@clinic-os/dock-sdk/react';
import { cn, FilledButton, MessageLine, WordAction } from '@clinic-os/ui';
import { useEffect } from 'react';
import type { PreviewLanguage } from '../../consult/rx-text';
import type { ConsultDraft } from '../../consult/useConsultDraft';
import type { ConsultQueueItemDto } from '../../lib/consult-api';
import { ConsultPrintShareBar } from './ConsultPrintShareBar';

export interface ApproveBarProps {
  draft: ConsultDraft;
  /** Why Approve can't be pressed, or null. */
  blocked: string | null;
  /** Blocked only until something finishes: nothing is wrong. */
  waiting: boolean;
  lang: PreviewLanguage;
  nextPatient: ConsultQueueItemDto | null;
  onComplete?: () => void;
  onNavigate: (path: string) => void;
}

const SAVE_WORDS: Record<ConsultDraft['saveState'], string> = {
  none: '',
  waiting: '',
  saved: 'Saved',
  failed: 'Not saved yet. Keep this page open.',
  refused: 'Not saved. Press Save draft to see why.',
};

/** Stays at the bottom of the screen: what is missing, Save draft, and Approve. */
export function ApproveBar({
  draft,
  blocked,
  waiting,
  lang,
  nextPatient,
  onComplete,
  onNavigate,
}: ApproveBarProps) {
  const { approved, approving, workspace } = draft;
  const finish = onComplete ?? (() => onNavigate('/consult'));
  // A field reached with the keyboard must not end up behind this bar.
  useEffect(() => {
    const html = document.documentElement;
    const before = html.style.scrollPaddingBottom;
    html.style.scrollPaddingBottom = '96px';
    return () => {
      html.style.scrollPaddingBottom = before;
    };
  }, []);

  const state = approving ? 'saving' : approved ? 'approved' : blocked ? 'blocked' : 'ready';
  return (
    <footer
      className={cn(
        'z-10 bg-soma-side print:hidden',
        // On a short screen (a phone on its side, 200% zoom) it would cover the form.
        '[@media(min-height:480px)]:sticky [@media(min-height:480px)]:bottom-0',
      )}
    >
      {draft.error && (
        <div className="flex flex-wrap items-center bg-white pr-6">
          <MessageLine tone="danger" lead={draft.error} className="min-w-0 flex-1 !px-6" />
          <WordAction aria-label="Dismiss error" onClick={draft.dismissError}>
            Close
          </WordAction>
        </div>
      )}
      {approved && (
        <div className="soma-in flex flex-wrap items-center gap-x-8 gap-y-1 px-6 pt-2">
          <strong role="status" className="font-semibold">
            {`Prescription v${approved.prescription.version} approved & saved`}
          </strong>
          <DockSlot
            name="consult.handoff"
            props={{
              encounterId: workspace.encounter.id,
              prescription: approved.prescription,
              patient: workspace.patient,
              clinic: workspace.clinic,
            }}
          />
          <ConsultPrintShareBar
            prescription={approved.prescription}
            patient={workspace.patient}
            clinic={workspace.clinic}
            vitals={workspace.encounter.vitals}
            language={lang}
            onNotify={draft.notify}
          />
        </div>
      )}
      <div className="flex min-h-[60px] flex-wrap items-center gap-x-6 gap-y-1 px-6 py-2">
        <WordAction busy={draft.saving} busyLabel="Saving" onClick={() => void draft.saveDraft()}>
          Save draft
        </WordAction>
        {!approved && workspace.encounter.status === 'completed' && (
          <WordAction onClick={finish}>Close visit</WordAction>
        )}
        <span
          role="status"
          className={
            !draft.note && (draft.saveState === 'failed' || draft.saveState === 'refused')
              ? 'font-semibold text-soma-red'
              : 'text-soma-muted'
          }
        >
          {draft.note ?? SAVE_WORDS[draft.saveState]}
        </span>
        <div
          data-approve-blocker={blocked ? 'true' : undefined}
          className="ml-auto flex flex-wrap items-center justify-end gap-x-6 gap-y-1"
        >
          {blocked && (
            <span
              role="status"
              className={waiting ? 'text-soma-muted' : 'font-semibold text-soma-red'}
            >
              {blocked}
            </span>
          )}
          {approved && nextPatient ? (
            <>
              <WordAction onClick={finish}>Complete consultation</WordAction>
              <FilledButton onClick={() => onNavigate(`/consult/${nextPatient.encounter_id}`)}>
                {`Next: ${nextPatient.patient.full_name}`}
              </FilledButton>
            </>
          ) : approved ? (
            <FilledButton onClick={finish}>Complete consultation</FilledButton>
          ) : (
            <FilledButton
              data-state={state}
              disabled={state === 'blocked'}
              busy={approving}
              busyLabel="Approving"
              title="Ctrl or ⌘ and Enter"
              onClick={() => void draft.approve()}
            >
              <span>Approve</span>
            </FilledButton>
          )}
        </div>
      </div>
    </footer>
  );
}
