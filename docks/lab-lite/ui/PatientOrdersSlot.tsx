import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { SkeletonRows, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  UuidParamSchema,
  type LabOrderDetail,
  type LabOrderSummary,
  type LabPermissions,
} from '../api/schemas';
import { errorText, fetchOrder, fetchPatientOrders, reviewOrder, saveResults } from './api-client';
import { EarlierVersions, ResultForm, ResultView } from './OrderPanel';
import { ErrorNote, formatWhen, FULFILLMENT_LABEL, STATUS_LABEL } from './shared';

/**
 * `patient.profile.tab` and `consult.history`: the lab orders and reports of the patient on
 * screen. Reports expand inline (values, abnormal flags, uploaded file download), and pending
 * outside orders can be marked done or given a report file without leaving the consultation.
 */
export default function PatientOrdersSlot(props: DockSlotProps = {}) {
  const patientId = UuidParamSchema.safeParse(props.patientId);
  return patientId.success ? <Orders key={patientId.data} patientId={patientId.data} /> : null;
}

function Orders({ patientId }: { patientId: string }) {
  const [orders, setOrders] = useState<LabOrderSummary[] | null>(null);
  const [can, setCan] = useState<LabPermissions | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [order, setOrder] = useState<LabOrderDetail | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wanted = useRef<string | null>(null);
  const autoOpened = useRef(false);

  const openOrder = useCallback(async (id: string) => {
    wanted.current = id;
    setOpenId(id);
    setOrder(null);
    setAttaching(false);
    setError(null);
    try {
      const res = await fetchOrder(id);
      if (wanted.current === id) {
        setOrder(res.order);
        if (res.can) setCan(res.can);
      }
    } catch (err) {
      if (wanted.current !== id) return;
      setOpenId(null);
      setError(errorText(err, 'Could not open this order.'));
    }
  }, []);

  useEffect(() => {
    let live = true;
    fetchPatientOrders(patientId)
      .then((res) => {
        if (!live) return;
        setOrders(res.orders);
        if (res.can) setCan(res.can);
        if (!autoOpened.current) {
          autoOpened.current = true;
          const newestReady = res.orders.find(
            (o) => o.status === 'resulted' || o.status === 'shared',
          );
          if (newestReady) void openOrder(newestReady.id);
        }
      })
      .catch((err: unknown) => {
        if (live) setError(errorText(err, 'Could not load lab orders.'));
      });
    return () => {
      live = false;
    };
  }, [patientId, openOrder]);

  const toggle = (id: string) => {
    if (openId === id) {
      wanted.current = null;
      setOpenId(null);
      setOrder(null);
      setAttaching(false);
      return;
    }
    void openOrder(id);
  };

  const applySaved = (next: LabOrderDetail) => {
    setOrder(next);
    setAttaching(false);
    setOrders((prev) =>
      prev ? prev.map((o) => (o.id === next.id ? { ...o, status: next.status } : o)) : prev,
    );
  };

  const markReviewed = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await reviewOrder(id);
      applySaved(res.order);
    } catch (err) {
      setError(errorText(err, 'Could not mark this order done.'));
    } finally {
      setBusy(false);
    }
  };

  const uploadReport = async (
    id: string,
    input: Parameters<typeof saveResults>[1],
    file: File | null,
  ) => {
    setBusy(true);
    setError(null);
    try {
      const res = await saveResults(id, input, file);
      applySaved(res.order);
    } catch (err) {
      setError(errorText(err, 'Could not save the report.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      data-lab-patient-slot=""
      aria-label="Lab orders"
      className="mb-4 flex flex-col gap-2 font-soma text-soma-md text-soma-ink print:hidden"
    >
      <h3 className="text-soma-h2 font-semibold">Lab</h3>
      <ErrorNote text={error} />
      {orders?.length === 0 && <p className="text-soma-muted">No lab orders yet.</p>}
      <ul>
        {orders?.map((o) => {
          const isOpen = openId === o.id;
          const isOutside = o.fulfillment === 'outside';
          const detail = isOpen && order?.id === o.id ? order : null;
          const reportReady = o.status === 'resulted' || o.status === 'shared';
          return (
            <li key={o.id} className="border-b border-soma-row py-2">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <WordAction
                  className="!whitespace-normal text-left font-semibold"
                  aria-expanded={isOpen}
                  onClick={() => toggle(o.id)}
                >
                  {o.test_names.join(', ')}
                </WordAction>
                <span className="text-soma-sm text-soma-muted">
                  {`${isOutside ? `${FULFILLMENT_LABEL.outside} · ` : ''}${STATUS_LABEL[o.status]} · ${formatWhen(o.ordered_at)}`}
                </span>
                {reportReady && !isOpen && (
                  <span className="text-soma-sm font-semibold text-soma-pen">Report ready</span>
                )}
              </div>
              {isOpen && (
                <div className="mt-2 flex flex-col gap-2 pl-2">
                  {!detail ? (
                    <SkeletonRows rows={2} label="Opening lab report" />
                  ) : attaching && detail.fulfillment === 'outside' && can?.record ? (
                    <ResultForm
                      order={detail}
                      current={detail.results[0]}
                      busy={busy}
                      onSave={(input, file) => void uploadReport(detail.id, input, file)}
                      onStop={() => setAttaching(false)}
                    />
                  ) : (
                    <>
                      {detail.results[0] ? (
                        <ResultView order={detail} result={detail.results[0]} />
                      ) : detail.status === 'reviewed' ? (
                        <p className="text-soma-sm text-soma-muted">
                          {`Outside report reviewed on paper${detail.reviewed_at ? ` · ${formatWhen(detail.reviewed_at)}` : ''}.`}
                        </p>
                      ) : (
                        <p className="text-soma-sm text-soma-muted">
                          {detail.result_version > 0
                            ? 'Your role cannot see lab results.'
                            : 'No result yet.'}
                        </p>
                      )}
                      {detail.fulfillment === 'outside' &&
                        (detail.status === 'ordered' || detail.status === 'reviewed') && (
                          <div className="flex flex-wrap items-center gap-4">
                            {detail.status === 'ordered' && can?.order && (
                              <WordAction
                                disabled={busy}
                                onClick={() => void markReviewed(detail.id)}
                              >
                                Mark done (paper seen)
                              </WordAction>
                            )}
                            {can?.record && (
                              <WordAction disabled={busy} onClick={() => setAttaching(true)}>
                                Attach report
                              </WordAction>
                            )}
                          </div>
                        )}
                      {detail.cancel_reason && (
                        <p className="text-soma-sm">{`Reason: ${detail.cancel_reason}`}</p>
                      )}
                      <EarlierVersions order={detail} />
                      <a
                        href={`/lab-lite?order=${o.id}`}
                        className="self-start text-soma-sm text-soma-pen underline-offset-4 hover:underline"
                      >
                        Open in Lab
                      </a>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
