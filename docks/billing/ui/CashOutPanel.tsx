import { Field, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import { formatInrFromPaise, parseRupeesToPaise, type CashOutInput } from '../api/schemas';
import type { CashOutDto } from './types';

/** Cash that left the drawer today, for example for printer paper. */
export function CashOutPanel({
  entries,
  canEdit,
  canAdd,
  busy,
  onAdd,
  onCancel,
}: {
  entries: readonly CashOutDto[];
  /** False once the day is closed. */
  canEdit: boolean;
  /** New entries are always for today. */
  canAdd: boolean;
  busy: boolean;
  /** Both resolve to true once saved. */
  onAdd: (input: CashOutInput) => Promise<boolean>;
  onCancel: (id: string, reason: string) => Promise<boolean>;
}) {
  // Kept until the entry is saved, so pressing the button again can't record it twice.
  const [id, setId] = useState<string | null>(null);
  const [purpose, setPurpose] = useState('');
  const [amount, setAmount] = useState('');
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const paise = parseRupeesToPaise(amount);
  const ready = Boolean(purpose.trim()) && paise !== null && paise > 0;

  const add = async () => {
    if (!ready || paise === null) return;
    const entryId = id ?? crypto.randomUUID();
    setId(entryId);
    if (await onAdd({ id: entryId, purpose: purpose.trim(), amount_paise: paise })) {
      setId(null);
      setPurpose('');
      setAmount('');
    }
  };
  const cancel = async (entryId: string) => {
    if (await onCancel(entryId, reason.trim())) {
      setCancelling(null);
      setReason('');
    }
  };

  return (
    <section aria-label="Cash paid out" className="flex flex-col gap-2">
      <h2 className="text-soma-h2 font-semibold">Cash paid out</h2>
      {entries.length === 0 ? (
        <p className="text-soma-muted">No cash was paid out on this day.</p>
      ) : (
        <ul>
          {entries.map((entry) => (
            <li key={entry.id} className="border-b border-soma-row py-1">
              <div className="flex flex-wrap items-center justify-between gap-x-4">
                <span className="min-w-0 break-words">
                  {entry.purpose}
                  {entry.cancelled_at ? ` (cancelled: ${entry.cancel_reason ?? ''})` : ''}
                </span>
                <span className="ml-auto flex items-center gap-4">
                  <span className={`tabular-nums ${entry.cancelled_at ? 'line-through' : ''}`}>
                    {formatInrFromPaise(entry.amount_paise)}
                  </span>
                  {canEdit && !entry.cancelled_at && cancelling !== entry.id ? (
                    <WordAction
                      aria-label={`Cancel ${entry.purpose}`}
                      onClick={() => {
                        setCancelling(entry.id);
                        setReason('');
                      }}
                      className="print:hidden"
                    >
                      Cancel
                    </WordAction>
                  ) : null}
                </span>
              </div>
              {canEdit && cancelling === entry.id && !entry.cancelled_at ? (
                <div className="flex flex-wrap items-end gap-4 print:hidden">
                  <Field
                    label="Why is it cancelled?"
                    className="min-w-[12rem] flex-1"
                    maxLength={240}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                  <WordAction
                    disabled={busy || !reason.trim()}
                    onClick={() => void cancel(entry.id)}
                  >
                    Cancel entry
                  </WordAction>
                  <WordAction onClick={() => setCancelling(null)}>Keep it</WordAction>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canEdit && canAdd ? (
        <form
          aria-label="Record cash paid out"
          className="flex flex-wrap items-end gap-x-6 gap-y-2 print:hidden"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <Field
            label="What was it for?"
            className="min-w-[10rem] flex-[2]"
            maxLength={160}
            value={purpose}
            onChange={(e) => {
              setPurpose(e.target.value);
              setId(null);
            }}
          />
          <Field
            label="Amount (₹)"
            className="min-w-[7rem] flex-1"
            inputMode="decimal"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setId(null);
            }}
          />
          <WordAction type="submit" disabled={busy || !ready}>
            Record
          </WordAction>
        </form>
      ) : null}
    </section>
  );
}
