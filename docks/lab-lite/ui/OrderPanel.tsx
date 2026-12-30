import { Field, FilledButton, WordAction, whatsAppTab } from '@clinic-os/ui';
import { deliveryWords } from '@clinic-os/station/messaging/delivery';
import { useState, type FormEvent } from 'react';
import type { LabOrderDetail, LabPermissions, LabResultVersion } from '../api/schemas';
import {
  cancelOrder,
  collectOrder,
  errorText,
  fileUrl,
  reviewOrder,
  saveResults,
  shareOrder,
} from './api-client';
import { ErrorNote, formatWhen, FULFILLMENT_LABEL, patientLabel, STATUS_LABEL } from './shared';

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
  const [attaching, setAttaching] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [waUrl, setWaUrl] = useState<string | null>(null);

  const run = async (action: () => Promise<{ order: LabOrderDetail }>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await action();
      setCorrecting(false);
      setAttaching(false);
      setCancelling(false);
      onSaved(res.order);
    } catch (err) {
      setError(errorText(err, fallback));
      onRefused();
    } finally {
      setBusy(false);
    }
  };

  const share = (byHand: boolean) => {
    const chat = whatsAppTab();
    return run(async () => {
      const res = await shareOrder(order.id, byHand);
      setWaUrl(res.wa_me_url);
      if (res.wa_me_url) chat.open(res.wa_me_url);
      return res;
    }, 'Could not open the WhatsApp message.').finally(chat.close);
  };

  const isOutside = order.fulfillment === 'outside';
  const current = order.results[0];
  const entering = can.record && (order.status === 'collected' || correcting || attaching);
  const hasResult = order.status === 'resulted' || order.status === 'shared';
  const newerThanShared =
    order.shared_version !== null && order.shared_version < order.result_version;
  const delivery = newerThanShared ? null : order.delivery;
  const Share = order.status === 'resulted' || newerThanShared ? FilledButton : WordAction;

  return (
    <section
      aria-label="Lab order"
      className="flex flex-col gap-4 font-soma text-soma-md text-soma-ink"
    >
      <header>
        <h2 className="font-soma-head text-soma-h2 font-bold">{patientLabel(order)}</h2>
        <p className="text-soma-muted">
          {`Order ${order.order_number}${isOutside ? ` · ${FULFILLMENT_LABEL.outside}` : ''} · ${STATUS_LABEL[order.status]} · ordered ${formatWhen(order.ordered_at)}`}
        </p>
      </header>

      {entering ? (
        <ResultForm
          key={`${order.result_version}-${attaching ? 'attach' : 'edit'}`}
          order={order}
          current={current}
          busy={busy}
          onSave={(input, file) =>
            void run(() => saveResults(order.id, input, file), 'Could not save the result.')
          }
          {...(correcting
            ? { onStop: () => setCorrecting(false) }
            : attaching
              ? { onStop: () => setAttaching(false) }
              : {})}
        />
      ) : current ? (
        <ResultView order={order} result={current} />
      ) : (
        <ul className="flex flex-col gap-1 text-soma-ink">
          {order.items.map((i) => (
            <li key={i.id}>
              {i.test_name}
              <span className="text-soma-muted">{` · ${i.sample_type}`}</span>
            </li>
          ))}
        </ul>
      )}

      {order.status === 'reviewed' && !entering && (
        <p className="text-soma-sm text-soma-muted">
          {`Outside report reviewed on paper${order.reviewed_at ? ` · ${formatWhen(order.reviewed_at)}` : ''}.`}
        </p>
      )}
      {order.cancel_reason && <p className="text-soma-ink">{`Reason: ${order.cancel_reason}`}</p>}
      <ErrorNote text={error} />

      {!entering && (
        <div className="flex flex-wrap items-center gap-4">
          {order.status === 'ordered' && !isOutside && can.record && (
            <FilledButton
              disabled={busy}
              onClick={() => void run(() => collectOrder(order.id), 'Could not save. Try again.')}
            >
              Mark sample collected
            </FilledButton>
          )}
          {order.status === 'ordered' && isOutside && can.order && (
            <FilledButton
              disabled={busy}
              onClick={() => void run(() => reviewOrder(order.id), 'Could not save. Try again.')}
            >
              Mark done (paper seen)
            </FilledButton>
          )}
          {order.status === 'ordered' && isOutside && can.record && (
            <WordAction disabled={busy} onClick={() => setAttaching(true)}>
              Attach outside report
            </WordAction>
          )}
          {order.status === 'reviewed' && isOutside && can.record && (
            <WordAction disabled={busy} onClick={() => setAttaching(true)}>
              Attach report file
            </WordAction>
          )}
          {hasResult && can.share && (
            <Share disabled={busy || !order.whatsapp_consent} onClick={() => void share(false)}>
              {order.status === 'shared' ? 'Tell patient again' : 'Tell patient on WhatsApp'}
            </Share>
          )}
          {hasResult && can.share && (delivery ?? error) && (
            <WordAction disabled={busy || !order.whatsapp_consent} onClick={() => void share(true)}>
              Send by hand
            </WordAction>
          )}
          {hasResult && can.record && (
            <WordAction onClick={() => setCorrecting(true)}>Correct result</WordAction>
          )}
        </div>
      )}
      {hasResult && can.share && !entering && (
        <p className="text-soma-sm text-soma-muted">
          {!order.whatsapp_consent
            ? 'The patient has not agreed to WhatsApp messages.'
            : newerThanShared
              ? 'The result was corrected after the patient was told.'
              : delivery
                ? `WhatsApp: ${deliveryWords(delivery)}`
                : 'The message only says that a report is ready at the clinic.'}
          {waUrl && (
            <>
              {' '}
              <a
                href={waUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-soma-pen underline"
              >
                Open WhatsApp
              </a>
            </>
          )}
        </p>
      )}

      {can.cancel && (order.status === 'ordered' || order.status === 'collected') && (
        <div>
          {cancelling ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void run(() => cancelOrder(order.id, reason.trim()), 'Could not cancel.');
              }}
            >
              <Field
                label="Why is it cancelled?"
                required
                autoFocus
                maxLength={240}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <div className="flex gap-6">
                <WordAction type="submit" disabled={busy || !reason.trim()}>
                  Cancel this order
                </WordAction>
                <WordAction onClick={() => setCancelling(false)}>Keep it</WordAction>
              </div>
            </form>
          ) : (
            <WordAction onClick={() => setCancelling(true)}>Cancel order</WordAction>
          )}
        </div>
      )}

      {!entering && <EarlierVersions order={order} />}
    </section>
  );
}

/** The results that a correction replaced. */
export function EarlierVersions({ order }: { order: LabOrderDetail }) {
  if (order.results.length < 2) return null;
  return (
    <details>
      <summary className="min-h-[44px] cursor-pointer font-semibold text-soma-pen md:min-h-[40px]">
        Earlier versions
      </summary>
      <div className="flex flex-col gap-4 pt-3">
        {order.results.slice(1).map((r) => (
          <ResultView key={r.version} order={order} result={r} />
        ))}
      </div>
    </details>
  );
}

/** Shows what staff typed. The range is the clinic's own text; no code compares the two. */
export function ResultView({ order, result }: { order: LabOrderDetail; result: LabResultVersion }) {
  return (
    <div className="flex flex-col gap-2 text-soma-ink">
      <dl className="flex flex-col gap-2">
        {order.items.map((item) => {
          const v = result.values.find((x) => x.item_id === item.id);
          return (
            <div key={item.id}>
              <dt className="text-soma-muted">{item.test_name}</dt>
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
                  <span className="block text-soma-sm text-soma-muted">
                    {`Reference: ${item.reference_range}`}
                  </span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      {result.file && (
        <a href={fileUrl(order.id, result.file.id)} className="text-soma-pen underline self-start">
          Download report
        </a>
      )}
      <p className="text-soma-sm text-soma-muted">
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

export function ResultForm({ order, current, busy, onSave, onStop }: ResultFormProps) {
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
    <form onSubmit={submit} className="flex flex-col gap-4">
      {order.items.map((item) => (
        <div key={item.id} className="flex flex-col gap-1">
          <Field
            label={item.unit ? `${item.test_name} (${item.unit})` : item.test_name}
            maxLength={500}
            autoComplete="off"
            value={values[item.id] ?? ''}
            onChange={(e) => setValues((p) => ({ ...p, [item.id]: e.target.value }))}
          />
          <div className="flex items-center justify-between gap-3 text-soma-sm text-soma-muted">
            <span>{item.reference_range ? `Reference: ${item.reference_range}` : ''}</span>
            <label className="flex min-h-[44px] shrink-0 items-center gap-2 md:min-h-[32px]">
              <input
                type="checkbox"
                className="accent-soma-pen"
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
      <label className="flex flex-col gap-1 text-soma-ink">
        {current?.file ? 'Replace the report file' : 'Report file (PDF, PNG or JPEG, up to 5 MB)'}
        <input
          type="file"
          accept="application/pdf,image/png,image/jpeg"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="text-soma-md"
        />
      </label>
      {current?.file && !file && (
        <label className="flex items-center gap-2 text-soma-ink">
          <input
            type="checkbox"
            className="accent-soma-pen"
            checked={keepFile}
            onChange={(e) => setKeepFile(e.target.checked)}
          />
          Keep the current report file
        </label>
      )}
      <div className="flex items-center gap-4">
        <FilledButton type="submit" busy={busy} busyLabel="Saving" disabled={!complete}>
          {current ? 'Save correction' : 'Save result'}
        </FilledButton>
        {onStop && <WordAction onClick={onStop}>Stop</WordAction>}
      </div>
      {current && <p className="text-soma-sm text-soma-muted">The earlier version is kept.</p>}
    </form>
  );
}
