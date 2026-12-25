import {
  ApprovableRxSchema,
  RxDraftSchema,
  type RxDraft,
  type RxDraftDrug,
} from '@clinic-os/schemas';

/*
 * Repeat Last Rx helper (T-023).
 *
 * Clinical safety rule: copying a prior approved prescription NEVER auto-approves it.
 * Every copied medication gets `source_quote: null` and is listed in `needs_confirm` so the
 * doctor must tap to confirm each copied dose before `Approve, Print & Send` unlocks.
 */

export interface MedicationConfirmation {
  index: number;
  needs_confirm: true;
}

export interface RepeatLastRxResult {
  draft: RxDraft;
  /** Medication indexes in `draft.medications` whose copied doses need a doctor tap to confirm. */
  needs_confirm: number[];
  /** Explicit per-medication confirmation flags (`needs_confirm: true` for every copied row). */
  medication_confirmations: MedicationConfirmation[];
  /** Always `'draft'`: Repeat Last Rx never writes or returns an approved prescription. */
  status: 'draft';
  /** Always `false`: Repeat Last Rx never auto-approves. */
  auto_approved: false;
  /** Source prescription UUID (ids only, zero PII). */
  source_prescription_id: string | null;
}

export class RepeatLastRxError extends Error {
  readonly code: 'invalid_source_rx';
  constructor(code: 'invalid_source_rx') {
    super(`repeat_last_rx: ${code}`);
    this.name = 'RepeatLastRxError';
    this.code = code;
  }
}

function cloneCopiedMedication(m: RxDraftDrug): RxDraftDrug {
  return {
    brand: m.brand,
    generic_salt: m.generic_salt,
    dose: m.dose,
    frequency: m.frequency,
    duration:
      m.duration !== null && typeof m.duration === 'object' ? { ...m.duration } : m.duration,
    route: m.route,
    instructions: m.instructions,
    // Cleared explicitly: copied from a prior visit, never spoken in the current consultation.
    source_quote: null,
    confidence: null,
  };
}

/**
 * Pure helper: turns a patient's last approved Rx into a brand-new working `RxDraft`.
 * Copies medications, diagnosis, advice, and investigations; marks every copied medication
 * index as needing tap-to-confirm; never auto-approves.
 */
export function buildRepeatLastDraft(
  lastApprovedRx: RxDraft,
  sourcePrescriptionId: string | null = null,
): RepeatLastRxResult {
  const parsed = RxDraftSchema.safeParse(lastApprovedRx);
  if (!parsed.success) {
    // Code-only error: never include Zod issue text that might echo Rx/PII fields (L-039).
    throw new RepeatLastRxError('invalid_source_rx');
  }
  const src = parsed.data;
  const medications = src.medications.map(cloneCopiedMedication);
  const needs_confirm = medications.map((_, index) => index);
  const medication_confirmations: MedicationConfirmation[] = needs_confirm.map((index) => ({
    index,
    needs_confirm: true,
  }));

  const draft: RxDraft = {
    // Fresh visit complaints are entered or dictated anew; diagnosis, advice, tests & meds carry over.
    chief_complaints: [],
    diagnosis: src.diagnosis.map((d) => ({
      text: d.text,
      certainty: d.certainty,
      source_quote: null,
      confidence: null,
    })),
    investigations: src.investigations.map((i) => ({
      name: i.name,
      source_quote: null,
    })),
    advice: src.advice.map((a) => ({
      text: a.text,
      source_quote: null,
    })),
    prior_meds_mentioned_not_prescribed: [],
    follow_up: null,
    audio_quality: null,
    medications,
  };

  return {
    draft,
    needs_confirm,
    medication_confirmations,
    status: 'draft',
    auto_approved: false,
    source_prescription_id: sourcePrescriptionId,
  };
}

/** Marks a single copied medication index as confirmed by doctor tap. */
export function confirmRepeatedDose(pending: readonly number[], index: number): number[] {
  return pending.filter((i) => i !== index);
}

/**
 * Approval gate for a repeated draft: returns `false` while any copied medication is still
 * unconfirmed OR if `ApprovableRxSchema` fails (e.g. any required dose/salt/frequency/duration is null).
 */
export function canApproveRepeatedDraft(
  draft: RxDraft,
  pendingConfirmIndexes: readonly number[],
): boolean {
  if (pendingConfirmIndexes.length > 0) return false;
  return ApprovableRxSchema.safeParse(draft).success;
}
