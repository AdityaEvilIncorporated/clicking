import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { MessageLine, PAGE_ROWS, SkeletonRows, useShowMore, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { UuidParamSchema, type LabOrderDetail, type LabOrderSummary } from '../api/schemas';
import { errorText, fetchOrder, fetchPatientOrders } from './api-client';
import { EarlierVersions, ResultView } from './OrderPanel';
import { ErrorNote, formatWhen, STATUS_LABEL } from './shared';

/** Lab orders and results from before the feature was switched off. Read-only. */
export default function PastLabResults(props: DockSlotProps = {}) {
  const patientId = UuidParamSchema.safeParse(props.patientId);
  return patientId.success ? <Orders key={patientId.data} patientId={patientId.data} /> : null;
}

function Orders({ patientId }: { patientId: string }) {
  const [orders, setOrders] = useState<LabOrderSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [order, setOrder] = useState<LabOrderDetail | null>(null);
  /** The order pressed last: a slower answer for another one is dropped. */
  const wanted = useRef<string | null>(null);
  const { shown, hasMore, showMore } = useShowMore(orders ?? []);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setOrders((await fetchPatientOrders(patientId)).orders);
    } catch {
      setFailed(true);
    }
  }, [patientId]);
  useEffect(() => void load(), [load]);

  const toggle = async (id: string) => {
    const next = openId === id ? null : id;
    wanted.current = next;
    setOpenId(next);
    setOrder(null);
    setError(null);
    if (!next) return;
    try {
      const res = await fetchOrder(next);
      if (wanted.current === next) setOrder(res.order);
    } catch (err) {
      if (wanted.current !== next) return;
      setOpenId(null);
      setError(errorText(err, 'Could not open this order. Try again.'));
    }
  };

  return (
    <section aria-label="Past lab results" className="flex flex-col gap-1">
      <h3 className="text-soma-h2 font-semibold">Lab</h3>
      <ErrorNote text={error} />
      {failed ? (
        <MessageLine tone="danger" lead="Past lab results could not be loaded.">
          <WordAction onClick={() => void load()}>Try again</WordAction>
        </MessageLine>
      ) : !orders ? (
        <SkeletonRows rows={2} label="Loading past lab results" />
      ) : orders.length === 0 ? (
        <p className="text-soma-muted">No lab tests were ordered.</p>
      ) : (
        <ul>
          {shown.map((o) => (
            <li key={o.id} className="border-b border-soma-row py-2">
              <WordAction
                className="!whitespace-normal text-left"
                aria-expanded={openId === o.id}
                onClick={() => void toggle(o.id)}
              >
                {o.test_names.join(', ')}
              </WordAction>
              <span className="block text-soma-sm text-soma-muted">
                {`${STATUS_LABEL[o.status]}, ordered ${formatWhen(o.ordered_at)}`}
              </span>
              {openId === o.id &&
                (order ? (
                  <Details order={order} />
                ) : (
                  <SkeletonRows rows={2} label="Opening the order" />
                ))}
            </li>
          ))}
        </ul>
      )}
      {hasMore && <WordAction onClick={showMore}>Show {PAGE_ROWS} more</WordAction>}
    </section>
  );
}

function Details({ order }: { order: LabOrderDetail }) {
  const [current] = order.results;
  return (
    <div className="flex flex-col gap-2 pt-2">
      {current ? (
        <ResultView order={order} result={current} />
      ) : (
        <p className="text-soma-muted">
          {order.result_version > 0
            ? 'Your role cannot see lab results.'
            : 'No result was entered.'}
        </p>
      )}
      {order.cancel_reason && <p>{`Reason: ${order.cancel_reason}`}</p>}
      <EarlierVersions order={order} />
    </div>
  );
}
