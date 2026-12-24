import { formatInrFromPaise } from '../api/schemas';
import { METHOD_LABEL, METHODS, readPaymentDraft, type PaymentDraft, type PayMode } from './money';

const INPUT =
  'h-9 w-full px-2.5 rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm tabular-nums';
const LABEL =
  'flex flex-col gap-1 font-label text-label-sm text-light-on-surface-variant tabular-nums';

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
    <div className="flex flex-col gap-gutter-sm">
      <div role="group" aria-label="Paid by" className="grid grid-cols-5 gap-2">
        {modes.map((mode) => (
          <button
            key={mode}
            type="button"
            aria-pressed={draft.mode === mode}
            onClick={() => onChange({ ...draft, mode })}
            className={`h-9 rounded border font-label text-label-sm ${
              draft.mode === mode
                ? 'border-clinical-teal bg-light-primary-container text-light-on-primary-container'
                : 'border-light-outline-variant text-light-on-surface'
            }`}
          >
            {mode === 'split' ? 'Split' : METHOD_LABEL[mode]}
          </button>
        ))}
      </div>

      {draft.mode === 'split' ? (
        <div className="grid grid-cols-2 gap-gutter-sm">
          {METHODS.map((method) => (
            <label key={method} className={LABEL}>
              {METHOD_LABEL[method]} (₹)
              <input
                type="text"
                inputMode="decimal"
                value={draft.split[method]}
                onChange={(e) =>
                  onChange({ ...draft, split: { ...draft.split, [method]: e.target.value } })
                }
                className={INPUT}
              />
            </label>
          ))}
        </div>
      ) : null}

      {read.cashPaise > 0 ? (
        <div className="grid grid-cols-2 gap-gutter-sm items-end">
          <label className={LABEL}>
            Cash received (₹)
            <input
              type="text"
              inputMode="decimal"
              value={draft.cashReceived}
              onChange={(e) => onChange({ ...draft, cashReceived: e.target.value })}
              className={INPUT}
            />
          </label>
          <p
            data-testid="change-due"
            aria-live="polite"
            className="font-title text-title-md text-light-on-surface pb-1 tabular-nums"
          >
            {read.changePaise === null ? '' : `Give back ${formatInrFromPaise(read.changePaise)}`}
          </p>
        </div>
      ) : null}

      {hasUpi ? (
        <label className={LABEL}>
          UPI reference (optional)
          <input
            type="text"
            maxLength={80}
            value={draft.reference}
            onChange={(e) => onChange({ ...draft, reference: e.target.value })}
            className={INPUT}
          />
        </label>
      ) : null}

      {read.problem && read.payments.length > 0 ? (
        <p role="alert" className="font-body text-body-sm text-safety-red">
          {read.problem}
        </p>
      ) : draft.mode === 'split' && read.leftPaise > 0 ? (
        <p className="font-body text-body-sm text-safety-amber tabular-nums">
          {formatInrFromPaise(read.leftPaise)} will stay due
        </p>
      ) : null}
    </div>
  );
}
