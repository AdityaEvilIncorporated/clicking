import { DockSlot } from '@clinic-os/dock-sdk/react';
import { RxDraftSchema } from '@clinic-os/schemas';
import { GOOGLE_REFUSALS, isGoogleRefusal } from '@clinic-os/scribe/google';
import { cn, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import { CONSULT_TEMPLATES } from '../../consult/presets';
import type { ConsultDraft } from '../../consult/useConsultDraft';
import { Panel } from './Panel';

/** What a voice dock is doing: the draft is about to change, so it can't be approved yet. */
export type VoicePhase = 'idle' | 'recording' | 'writing';

export interface ActionRowProps {
  draft: ConsultDraft;
  recording: VoicePhase;
  dictating: VoicePhase;
  onRecording: (phase: VoicePhase) => void;
  onDictating: (phase: VoicePhase) => void;
  /** An enabled dock adds actions of its own. */
  hasMore: boolean;
  /** The clinic has Templates and formulary switched on. */
  hasTemplates: boolean;
  /** The clinic has Quick dictate switched on. */
  hasDictation: boolean;
}

/** Ways to fill the prescription without typing it. */
export function ActionRow({
  draft,
  recording,
  dictating,
  onRecording,
  onDictating,
  hasMore,
  hasTemplates,
  hasDictation,
}: ActionRowProps) {
  const [open, setOpen] = useState<'templates' | 'more' | null>(null);
  const { workspace } = draft;
  const encounterId = workspace.encounter.id;
  const ambient = workspace.scribe_mode === 'ambient';
  /** On paid Google with something missing: one sentence, and no button that can't work. */
  const refusal = workspace.scribe_refusal ?? null;
  const busy = recording !== 'idle' || dictating !== 'idle';
  /** One of the clinic's own templates. It is added to the draft like a ready-made one. */
  const applySaved = (raw: unknown, meta: { templateId: string; templateName: string }) => {
    const rx = RxDraftSchema.safeParse(raw);
    if (!rx.success) return;
    setOpen(null);
    draft.applyTemplate({ id: meta.templateId, label: meta.templateName, rx: rx.data });
  };
  const toggle = (id: 'templates' | 'more') => setOpen(open === id ? null : id);

  return (
    <div className="flex flex-col gap-2">
      {ambient && workspace.scribe_test_only && (
        <p role="note" className="font-semibold text-soma-red">
          Test data only. Do not record a real patient.
        </p>
      )}
      {ambient && !refusal && workspace.scribe_untested && (
        <p role="note" className="font-semibold text-soma-amber">
          Voice is not tested for this clinic. It can write a wrong medicine or dose, so check every
          line.
        </p>
      )}
      <div className="flex flex-wrap items-start gap-x-6 gap-y-1">
        {ambient && !refusal && workspace.ambient_consent_granted && (
          <div
            className={cn(
              recording === 'idle' ? 'min-w-0 empty:hidden has-[p]:w-full' : 'w-full',
              dictating !== 'idle' && 'hidden',
            )}
          >
            <DockSlot
              name="consult.capture"
              props={{ encounterId, onDraft: draft.onScribeDraft, onPhase: onRecording }}
            />
          </div>
        )}
        {/* The server takes no sound from a patient who has not agreed, so nothing offers it. */}
        {workspace.ambient_consent_granted && (
          <div
            className={cn('min-w-0 empty:hidden', (recording !== 'idle' || refusal) && 'hidden')}
          >
            <DockSlot
              name="consult.dictate"
              props={{
                encounterId,
                currentDraft: draft.rx,
                onMergedDraft: draft.onDictated,
                onDraft: draft.onScribeDraft,
                onPhase: onDictating,
              }}
            />
          </div>
        )}
        {/* Hidden, not disabled, while the microphone is on: only stopping matters then. */}
        <div className={cn('flex flex-wrap gap-x-6', busy && 'hidden')}>
          {hasTemplates && (
            <WordAction
              aria-expanded={open === 'templates'}
              aria-controls={open === 'templates' ? 'consult-templates' : undefined}
              onClick={() => toggle('templates')}
            >
              Templates
            </WordAction>
          )}
          <WordAction
            disabled={workspace.history.length === 0}
            onClick={() => void draft.repeatLast()}
          >
            Repeat last
          </WordAction>
          {hasMore && (
            <WordAction
              aria-expanded={open === 'more'}
              aria-controls={open === 'more' ? 'consult-more' : undefined}
              onClick={() => toggle('more')}
            >
              More
            </WordAction>
          )}
        </div>
      </div>

      {refusal && (
        <p role="status" className="text-soma-muted">
          {isGoogleRefusal(refusal)
            ? GOOGLE_REFUSALS[refusal]
            : 'Voice is off for this clinic. Type the prescription.'}
        </p>
      )}
      {(ambient || hasDictation) && !refusal && !workspace.ambient_consent_granted && (
        <p role="status" className="text-soma-muted">
          Voice recording is off: the patient has not agreed to it. Type the prescription.
        </p>
      )}

      {hasTemplates && open === 'templates' && !busy && (
        <Panel
          id="consult-templates"
          label="Templates"
          onClose={() => setOpen(null)}
          className="flex flex-col gap-1"
        >
          <DockSlot name="consult.templates" props={{ onApplyTemplate: applySaved }} />
          <h3 className="mt-2 text-soma-sm text-soma-muted">Ready-made</h3>
          <div className="flex flex-wrap gap-x-8">
            {CONSULT_TEMPLATES.map((tpl) => (
              <WordAction
                key={tpl.id}
                className="!whitespace-normal text-left"
                onClick={() => {
                  setOpen(null);
                  draft.applyTemplate(tpl);
                }}
              >
                {tpl.label}
              </WordAction>
            ))}
          </div>
        </Panel>
      )}
      {open === 'more' && (
        <Panel
          id="consult-more"
          label="Consultation actions"
          onClose={() => setOpen(null)}
          className={cn(busy && 'hidden')}
        >
          <DockSlot
            name="consult.actions"
            props={{
              encounterId,
              patientId: draft.workspace.patient.id,
              investigations: draft.rx.investigations.map((i) => i.name),
              onAddInvestigations: (names: string[]) => {
                draft.editRx((prev) => {
                  const seen = new Set(prev.investigations.map((i) => i.name.trim().toLowerCase()));
                  const added = names
                    .map((n) => n.trim())
                    .filter((n) => {
                      const key = n.toLowerCase();
                      if (!n || seen.has(key)) return false;
                      seen.add(key);
                      return true;
                    })
                    .map((name) => ({ name, source_quote: null }));
                  return added.length > 0
                    ? { ...prev, investigations: [...prev.investigations, ...added] }
                    : prev;
                });
              },
              onWeightSynced: draft.onWeightSynced,
              onApplyRx: draft.onScribeDraft,
            }}
          />
        </Panel>
      )}
    </div>
  );
}
