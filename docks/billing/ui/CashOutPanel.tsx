import { useState } from 'react';
import { formatInrFromPaise, parseRupeesToPaise, type CashOutInput } from '../api/schemas';
import type { CashOutDto } from './types';

const INPUT =
  'h-9 w-full px-2.5 rounded border border-light-outline-variant bg-light-surface text-light-on-surface text-body-sm';
const LABEL = 'flex flex-col gap-1 font-label text-label-sm text-light-on-surface-variant';
const BUTTON =
  'h-9 px-3 rounded border border-light-outline-variant font-label text-label-sm whitespace-nowrap disabled:opacity-50';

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
    <section
      aria-label="Cash paid out"
      className="max-w-2xl rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md flex flex-col gap-gutter-sm"
    >
      <h2 className="font-title text-title-md text-light-on-surface">Cash paid out</h2>
      {entries.length === 0 ? (
        <p className="font-body text-body-sm text-light-on-surface-variant">
          No cash was paid out on this day.
        </p>
      ) : (
        <ul className="flex flex-col gap-gutter-sm">
          {entries.map((entry) => (
            <li key={entry.id} className="flex flex-col gap-2 font-body text-body-sm">
              <div className="flex items-center justify-between gap-gutter-sm">
                <span>
                  {entry.purpose}
                  {entry.cancelled_at ? ` (cancelled: ${entry.cancel_reason ?? ''})` : ''}
                </span>
                <span className="flex items-center gap-gutter-sm">
                  <span
                    className={`font-mono tabular-nums ${entry.cancelled_at ? 'line-through' : ''}`}
                  >
                    {formatInrFromPaise(entry.amount_paise)}
                  </span>
                  {canEdit && !entry.cancelled_at && cancelling !== entry.id ? (
                    <button
                      type="button"
                      aria-label={`Cancel ${entry.purpose}`}
                      onClick={() => {
                        setCancelling(entry.id);
                        setReason('');
                      }}
                      className={`${BUTTON} print:hidden`}
                    >
                      Cancel
                    </button>
                  ) : null}
                </span>
              </div>
              {canEdit && cancelling === entry.id && !entry.cancelled_at ? (
                <div className="flex items-end gap-2 print:hidden">
                  <label className={`${LABEL} flex-1`}>
                    Why is it cancelled?
                    <input
                      type="text"
                      maxLength={240}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      className={INPUT}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={busy || !reason.trim()}
                    onClick={() => void cancel(entry.id)}
                    className={BUTTON}
                  >
                    Cancel entry
                  </button>
                  <button type="button" onClick={() => setCancelling(null)} className={BUTTON}>
                    Keep it
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canEdit && canAdd ? (
        <form
          aria-label="Record cash paid out"
          className="flex flex-wrap items-end gap-2 print:hidden"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <label className={`${LABEL} flex-1 min-w-[160px]`}>
            What was it for?
            <input
              type="text"
              maxLength={160}
              value={purpose}
              onChange={(e) => {
                setPurpose(e.target.value);
                setId(null);
              }}
              className={INPUT}
            />
          </label>
          <label className={`${LABEL} w-28`}>
            Amount (₹)
            <input
              type="text"
              inputMode="decimal"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                setId(null);
              }}
              className={`${INPUT} font-mono tabular-nums`}
            />
          </label>
          <button type="submit" disabled={busy || !ready} className={BUTTON}>
            Record
          </button>
        </form>
      ) : null}
    </section>
  );
}
