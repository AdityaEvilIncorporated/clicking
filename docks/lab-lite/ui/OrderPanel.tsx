import { useState, type FormEvent } from 'react';
import type { LabOrderDetail, LabPermissions, LabResultVersion } from '../api/schemas';
import {
  cancelOrder,
  collectOrder,
  errorText,
  fileUrl,
  saveResults,
  shareOrder,
} from './api-client';
import { ErrorNote, FIELD, formatWhen, LINK_BUTTON, PRIMARY_BUTTON, STATUS_LABEL } from './shared';

export interface OrderPanelProps {
  order: LabOrderDetail;
  can: LabPermissions;
  /** The order after a saved step. */
  onSaved: (order: LabOrderDetail) => void;
  /** Reload after a refused step: someone else may have changed the order. */
  onRefused: () => void;
}

export function OrderPanel({ order, can, onSaved, onRefused }: OrderPanelProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [waUrl, setWaUrl] = useState<string | null>(null);

  const run = async (action: () => Promise<{ order: LabOrderDetail }>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await action();
      setCorrecting(false);
      setCancelling(false);
      onSaved(res.order);
    } catch (err) {
      setError(errorText(err, fallback));
      onRefused();
    } finally {
      setBusy(false);
    }
  };

  const share = () =>
    run(async () => {
      const res = await shareOrder(order.id);
      setWaUrl(res.wa_me_url);
      window.open(res.wa_me_url, '_blank', 'noopener,noreferrer');
      return res;
    }, 'Could not open the WhatsApp message.');

  const current = order.results[0];
  const entering = can.record && (order.status === 'collected' || correcting);
  const hasResult = order.status === 'resulted' || order.status === 'shared';
  const newerThanShared =
    order.shared_version !== null && order.shared_version < order.result_version;

  return (
    <section aria-label="Lab order" className="flex flex-col gap-gutter-lg">
      <header>
        <h2 className="font-headline text-headline-md text-light-on-surface">
          {order.patient_name}
        </h2>
        <p className="font-body text-body-md text-light-on-surface-variant">
          {`${STATUS_LABEL[order.status]} · ordered ${formatWhen(order.ordered_at)}`}
        </p>
      </header>

      {entering ? (
        <ResultForm
          key={order.result_version}
          order={order}
          current={current}
          busy={busy}
          onSave={(input, file) =>
            void run(() => saveResults(order.id, input, file), 'Could not save the result.')
          }
          {...(correcting ? { onStop: () => setCorrecting(false) } : {})}
        />
      ) : current ? (
        <ResultView order={order} result={current} />
      ) : (
        <ul className="flex flex-col gap-gutter-xs font-body text-body-md text-light-on-surface">
          {order.items.map((i) => (
            <li key={i.id}>
              {i.test_name}
              <span className="text-light-on-surface-variant">{` · ${i.sample_type}`}</span>
            </li>
          ))}
        </ul>
      )}

      {order.cancel_reason && (
        <p className="font-body text-body-md text-light-on-surface">{`Reason: ${order.cancel_reason}`}</p>
      )}
      <ErrorNote text={error} />

      {!entering && (
        <div className="flex flex-wrap items-center gap-gutter-lg">
          {order.status === 'ordered' && can.record && (
            <button
              type="button"
              disabled={busy}
              className={PRIMARY_BUTTON}
              onClick={() => void run(() => collectOrder(order.id), 'Could not save. Try again.')}
            >
              Mark sample collected
            </button>
          )}
          {hasResult && can.share && (
            <button
              type="button"
              disabled={busy || !order.whatsapp_consent}
              className={
                order.status === 'resulted' || newerThanShared ? PRIMARY_BUTTON : LINK_BUTTON
              }
              onClick={() => void share()}
            >
              {order.status === 'shared' ? 'Tell patient again' : 'Tell patient on WhatsApp'}
            </button>
          )}
          {hasResult && can.record && (
            <button type="button" className={LINK_BUTTON} onClick={() => setCorrecting(true)}>
              Correct result
            </button>
          )}
        </div>
      )}
      {hasResult && can.share && !entering && (
        <p className="font-body text-body-sm text-light-on-surface-variant">
          {!order.whatsapp_consent
            ? 'The patient has not agreed to WhatsApp messages.'
            : newerThanShared
              ? 'The result was corrected after the patient was told.'
              : 'The message only says that a report is ready at the clinic.'}
          {waUrl && (
            <>
              {' '}
              <a
                href={waUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-clinical-teal underline"
              >
                Open WhatsApp
              </a>
            </>
          )}
        </p>
      )}

      {can.cancel && (order.status === 'ordered' || order.status === 'collected') && (
        <div className="border-t border-light-outline-variant pt-gutter-md">
          {cancelling ? (
            <form
              className="flex flex-col gap-gutter-sm"
              onSubmit={(e) => {
                e.preventDefault();
                void run(() => cancelOrder(order.id, reason.trim()), 'Could not cancel.');
              }}
            >
              <label className="flex flex-col gap-gutter-xs font-label text-label-sm text-light-on-surface-variant">
                Why is it cancelled?
                <input
                  required
                  maxLength={240}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className={FIELD}
                />
              </label>
              <div className="flex gap-gutter-lg">
                <button type="submit" disabled={busy || !reason.trim()} className={LINK_BUTTON}>
                  Cancel this order
                </button>
                <button type="button" className={LINK_BUTTON} onClick={() => setCancelling(false)}>
                  Keep it
                </button>
              </div>
            </form>
          ) : (
            <button type="button" className={LINK_BUTTON} onClick={() => setCancelling(true)}>
              Cancel order
            </button>
          )}
        </div>
      )}

      {order.results.length > 1 && !entering && (
        <details className="border-t border-light-outline-variant pt-gutter-md">
          <summary className="cursor-pointer font-label text-label-lg text-clinical-teal">
            Earlier versions
          </summary>
          <div className="flex flex-col gap-gutter-lg pt-gutter-md">
            {order.results.slice(1).map((r) => (
              <ResultView key={r.version} order={order} result={r} />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

/** Shows what staff typed. The range is the clinic's own text; no code compares the two. */
function ResultView({ order, result }: { order: LabOrderDetail; result: LabResultVersion }) {
  return (
    <div className="flex flex-col gap-gutter-sm font-body text-body-md text-light-on-surface">
      <dl className="flex flex-col gap-gutter-sm">
        {order.items.map((item) => {
          const v = result.values.find((x) => x.item_id === item.id);
          return (
            <div key={item.id}>
              <dt className="text-light-on-surface-variant">{item.test_name}</dt>
              <dd>
                {v ? (
                  <>
                    <strong>{[v.value, item.unit].filter(Boolean).join(' ')}</strong>
                    {v.abnormal && ' · Marked abnormal by staff'}
                  </>
                ) : (
                  'See report file'
                )}
                {item.reference_range && (
                  <span className="block text-body-sm text-light-on-surface-variant">
                    {`Reference: ${item.reference_range}`}
                  </span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      {result.file && (
        <a
          href={fileUrl(order.id, result.file.id)}
          className="text-clinical-teal underline self-start"
        >
          Download report
        </a>
      )}
      <p className="text-body-sm text-light-on-surface-variant">
        {`${result.version > 1 ? 'Corrected' : 'Entered'} ${formatWhen(result.entered_at)}`}
      </p>
    </div>
  );
}

interface ResultFormProps {
  order: LabOrderDetail;
  current: LabResultVersion | undefined;
  busy: boolean;
  onSave: (input: Parameters<typeof saveResults>[1], file: File | null) => void;
  onStop?: () => void;
}

function ResultForm({ order, current, busy, onSave, onStop }: ResultFormProps) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(current?.values.map((v) => [v.item_id, v.value]) ?? []),
  );
  const [abnormal, setAbnormal] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(current?.values.map((v) => [v.item_id, v.abnormal]) ?? []),
  );
  const [file, setFile] = useState<File | null>(null);
  const [keepFile, setKeepFile] = useState(true);
  const keeping = Boolean(current?.file) && keepFile && !file;

  const filled = order.items.filter((i) => values[i.id]?.trim());
  const complete = file !== null || keeping || filled.length === order.items.length;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave(
      {
        base_version: order.result_version,
        values: filled.map((i) => ({
          item_id: i.id,
          value: values[i.id]?.trim() ?? '',
          abnormal: abnormal[i.id] ?? false,
        })),
        keep_file: keeping,
      },
      file,
    );
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-gutter-lg">
      {order.items.map((item) => (
        <div key={item.id} className="flex flex-col gap-gutter-xs">
          <label className="flex flex-col gap-gutter-xs font-label text-label-lg text-light-on-surface">
            {item.unit ? `${item.test_name} (${item.unit})` : item.test_name}
            <input
              maxLength={500}
              autoComplete="off"
              value={values[item.id] ?? ''}
              onChange={(e) => setValues((p) => ({ ...p, [item.id]: e.target.value }))}
              className={FIELD}
            />
          </label>
          <div className="flex items-center justify-between gap-gutter-md font-body text-body-sm text-light-on-surface-variant">
            <span>{item.reference_range ? `Reference: ${item.reference_range}` : ''}</span>
            <label className="flex items-center gap-gutter-sm shrink-0">
              <input
                type="checkbox"
                className="accent-clinical-teal"
                aria-label={`Mark ${item.test_name} abnormal`}
                disabled={!values[item.id]?.trim()}
                checked={abnormal[item.id] ?? false}
                onChange={(e) => setAbnormal((p) => ({ ...p, [item.id]: e.target.checked }))}
              />
              Abnormal
            </label>
          </div>
        </div>
      ))}
      <label className="flex flex-col gap-gutter-xs font-label text-label-lg text-light-on-surface">
        {current?.file ? 'Replace the report file' : 'Report file (PDF, PNG or JPEG, up to 5 MB)'}
        <input
          type="file"
          accept="application/pdf,image/png,image/jpeg"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="font-body text-body-md"
        />
      </label>
      {current?.file && !file && (
        <label className="flex items-center gap-gutter-sm font-body text-body-md text-light-on-surface">
          <input
            type="checkbox"
            className="accent-clinical-teal"
            checked={keepFile}
            onChange={(e) => setKeepFile(e.target.checked)}
          />
          Keep the current report file
        </label>
      )}
      <div className="flex items-center gap-gutter-lg">
        <button type="submit" disabled={busy || !complete} className={PRIMARY_BUTTON}>
          {busy ? 'Saving…' : current ? 'Save correction' : 'Save result'}
        </button>
        {onStop && (
          <button type="button" className={LINK_BUTTON} onClick={onStop}>
            Stop
          </button>
        )}
      </div>
      {current && (
        <p className="font-body text-body-sm text-light-on-surface-variant">
          The earlier version is kept.
        </p>
      )}
    </form>
  );
}
