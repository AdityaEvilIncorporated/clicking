import { cn, FilledButton, Field, TravellingToken, WordAction } from '@clinic-os/ui';
import { useState, type FormEvent, type ReactNode } from 'react';
import { formatVitalsLine, nameWithAge, vitalsToForm, type VitalsForm } from '../../consult/format';
import type { ConsultWorkspaceDto } from '../../lib/consult-api';
import { Panel } from './Panel';

const VITALS_ID = 'consult-vitals';

/** The one most important band: who this is and what they must not be given. */
export function Band({ children, queueButton }: { children: ReactNode; queueButton: ReactNode }) {
  return (
    <header
      className={cn(
        'flex min-h-[56px] flex-wrap items-center gap-x-4 gap-y-1 bg-soma-band px-6 py-2',
        'print:hidden',
      )}
    >
      {children}
      <span className="ml-auto">{queueButton}</span>
    </header>
  );
}

export interface PatientBandProps {
  workspace: ConsultWorkspaceDto;
  vitalsOpen: boolean;
  onToggleVitals: () => void;
  onOpenRecord?: () => void;
  onReferDoctor?: () => void;
  queueButton: ReactNode;
}

export function PatientBand({
  workspace,
  vitalsOpen,
  onToggleVitals,
  onOpenRecord,
  onReferDoctor,
  queueButton,
}: PatientBandProps) {
  const { patient, encounter } = workspace;
  return (
    <Band queueButton={queueButton}>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-0.5 font-soma-head text-soma-title">
        <span className="text-soma-pen">
          <span className="sr-only">Token </span>
          <TravellingToken id={encounter.id}>{String(encounter.token_number)}</TravellingToken>
        </span>
        <h1 className="min-w-0 break-words">{nameWithAge(patient)}</h1>
        {patient.patient_code && (
          <span className="text-soma-sm font-normal text-soma-muted tabular-nums">
            {patient.patient_code}
          </span>
        )}
      </div>
      {patient.allergies.map((a) => (
        <strong key={a.substance} className="bg-soma-red px-2 py-0.5 font-semibold text-white">
          {`Allergy: ${a.substance}`}
        </strong>
      ))}
      <WordAction
        title="Edit vitals"
        aria-expanded={vitalsOpen}
        aria-controls={vitalsOpen ? VITALS_ID : undefined}
        onClick={onToggleVitals}
        className="!whitespace-normal text-left tabular-nums"
      >
        {formatVitalsLine(encounter.vitals, encounter.vitals_unread) || 'Add vitals'}
      </WordAction>
      {onOpenRecord && <WordAction onClick={onOpenRecord}>Full record</WordAction>}
      {onReferDoctor && <WordAction onClick={onReferDoctor}>Refer doctor</WordAction>}
    </Band>
  );
}

const FIELDS: readonly {
  key: keyof VitalsForm;
  label: string;
  step?: string;
}[] = [
  { key: 'bp', label: 'BP' },
  { key: 'temp', label: 'Temp (°F)', step: '0.1' },
  { key: 'weight', label: 'Weight (kg)', step: '0.1' },
  { key: 'height', label: 'Height (cm)', step: '0.1' },
  { key: 'pulse', label: 'Pulse (bpm)', step: '1' },
  { key: 'spo2', label: 'SpO2 (%)', step: '1' },
];

export interface VitalsPanelProps {
  workspace: ConsultWorkspaceDto;
  /** Resolves true once saved. */
  onSave: (form: VitalsForm, shown: VitalsForm) => Promise<boolean>;
  onClose: () => void;
}

/** Starts from the vitals on screen each time it opens, so it can't write an old weight back. */
export function VitalsPanel({ workspace, onSave, onClose }: VitalsPanelProps) {
  const [shown] = useState(() =>
    vitalsToForm(workspace.encounter.vitals, workspace.patient.weight_kg),
  );
  const [form, setForm] = useState(shown);
  const [saving, setSaving] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const saved = await onSave(form, shown);
    setSaving(false);
    if (saved) onClose();
  };
  return (
    <Panel id={VITALS_ID} label="Vitals" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="flex flex-wrap items-end gap-x-6 gap-y-3">
        {FIELDS.map(({ key, label, step }) => (
          <Field
            key={key}
            label={label}
            className="w-24"
            value={form[key]}
            onChange={(e) => setForm({ ...form, [key]: e.target.value })}
            {...(step ? { type: 'number', step, inputMode: 'decimal' } : {})}
          />
        ))}
        <FilledButton type="submit" busy={saving} busyLabel="Saving">
          Save
        </FilledButton>
        <WordAction onClick={onClose}>Cancel</WordAction>
      </form>
    </Panel>
  );
}
