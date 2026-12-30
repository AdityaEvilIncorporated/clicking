import type { SafetyAlert } from '@clinic-os/safety';
import type { RxDraftDrug } from '@clinic-os/schemas';
import { cn, Field, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import { MAX_REASON, MIN_REASON, needsReason } from '../../consult/blocked';
import { describeSafetyAlert, medicineName } from '../../consult/medicines';
import { safetyAlertKey } from '../../lib/consult-api';

export interface MedicineAlertProps {
  alert: SafetyAlert;
  medications: readonly RxDraftDrug[];
  reason: string | undefined;
  onReason: (key: string, reason: string) => void;
  onClear: (key: string) => void;
  onRemove: (index: number) => void;
}

/** One safety warning. The ones that block need the medicine removed or a typed reason. */
export function MedicineAlert({
  alert,
  medications,
  reason,
  onReason,
  onClear,
  onRemove,
}: MedicineAlertProps) {
  const key = safetyAlertKey(alert);
  const [text, setText] = useState(reason ?? '');
  const [editing, setEditing] = useState(false);
  const attrs = { 'data-safety-alert': alert.code, 'data-safety-severity': alert.severity };

  if (!needsReason(alert)) {
    return (
      <p
        {...attrs}
        className={cn('py-1', alert.severity === 'warn' ? 'text-soma-amber' : 'text-soma-muted')}
      >
        {describeSafetyAlert(alert)}
      </p>
    );
  }

  const ready = text.trim().length >= MIN_REASON;
  const confirm = () => {
    if (!ready) return;
    onReason(key, text.trim());
    setEditing(false);
  };
  const removable = alert.indexes.filter((i) => medications[i] !== undefined);
  return (
    <div {...attrs} className="soma-nudge flex flex-col py-1">
      <p role="alert" className="font-semibold text-soma-red">
        {describeSafetyAlert(alert)}
      </p>
      {reason && !editing ? (
        <div className="flex flex-wrap items-center gap-x-6">
          <span className="min-w-0 break-words">{`Override recorded: ${reason}`}</span>
          <WordAction
            onClick={() => {
              setText(reason);
              setEditing(true);
            }}
          >
            Edit
          </WordAction>
          <WordAction
            onClick={() => {
              onClear(key);
              setText('');
              setEditing(false);
            }}
          >
            Clear
          </WordAction>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-x-6">
          <Field
            label="Reason to keep it"
            className="flex-[1_1_220px]"
            value={text}
            maxLength={MAX_REASON}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return;
              e.preventDefault();
              confirm();
            }}
          />
          <WordAction disabled={!ready} onClick={confirm}>
            Confirm override
          </WordAction>
        </div>
      )}
      <div className="flex flex-wrap gap-x-6">
        {removable.map((i) => {
          const med = medications[i];
          return (
            <WordAction
              key={i}
              className="!whitespace-normal text-left"
              onClick={() => onRemove(i)}
            >
              {removable.length > 1 && med
                ? `Remove medicine ${i + 1}, ${medicineName(med)}`
                : 'Remove medicine'}
            </WordAction>
          );
        })}
      </div>
    </div>
  );
}
