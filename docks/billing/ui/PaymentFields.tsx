import { Choice, Field, WordAction } from '@clinic-os/ui';
import { formatInrFromPaise } from '../api/schemas';
import { METHOD_LABEL, METHODS, readPaymentDraft, type PaymentDraft, type PayMode } from './money';

/** Notes a patient is likely to hand over. */
const NOTES = [500, 1000] as const;

/** How a bill is paid: one method for all of it, or a split. Cash shows the change to give back. */
export function PaymentFields({
  draft,
  duePaise,
  onChange,
}: {
  draft: PaymentDraft;
  duePaise: number;
  onChange: (next: PaymentDraft) => void;
}) {
  const read = readPaymentDraft(draft, duePaise);
  const modes: PayMode[] = [...METHODS, 'split'];
  const hasUpi = read.payments.some((p) => p.method === 'upi');

  return (
    <div className="flex flex-col gap-3">
      <Choice<PayMode>
        label="Paid by"
        options={modes.map((mode) => ({
          value: mode,
          label: mode === 'split' ? 'Split' : METHOD_LABEL[mode],
        }))}
        value={draft.mode}
        onChange={(mode) => onChange({ ...draft, mode })}
      />

      {draft.mode === 'split' ? (
        <div className="grid grid-cols-2 gap-4">
          {METHODS.map((method) => (
            <Field
              key={method}
              label={`${METHOD_LABEL[method]} (₹)`}
              inputMode="decimal"
              value={draft.split[method]}
              onChange={(e) =>
                onChange({ ...draft, split: { ...draft.split, [method]: e.target.value } })
              }
            />
          ))}
        </div>
      ) : null}

      {read.cashPaise > 0 ? (
        <div>
          <div className="flex items-end gap-4">
            <Field
              label="Cash received (₹)"
              inputMode="decimal"
              className="flex-1"
              value={draft.cashReceived}
              onChange={(e) => onChange({ ...draft, cashReceived: e.target.value })}
            />
            {NOTES.filter((note) => note * 100 >= read.cashPaise).map((note) => (
              <WordAction
                key={note}
                onClick={() => onChange({ ...draft, cashReceived: String(note) })}
              >
                {formatInrFromPaise(note * 100)}
              </WordAction>
            ))}
          </div>
          <p
            data-testid="change-due"
            aria-live="polite"
            className="min-h-[24px] pt-1 text-soma-lg font-semibold tabular-nums"
          >
            {read.changePaise === null ? '' : `Give back ${formatInrFromPaise(read.changePaise)}`}
          </p>
        </div>
      ) : null}

      {hasUpi ? (
        <Field
          label="UPI reference (optional)"
          maxLength={80}
          value={draft.reference}
          onChange={(e) => onChange({ ...draft, reference: e.target.value })}
        />
      ) : null}

      {read.problem && read.payments.length > 0 ? (
        <p role="alert" className="font-semibold text-soma-red">
          {read.problem}
        </p>
      ) : draft.mode === 'split' && read.leftPaise > 0 ? (
        <p className="font-semibold text-soma-amber tabular-nums">
          {formatInrFromPaise(read.leftPaise)} will stay due
        </p>
      ) : null}
    </div>
  );
}
