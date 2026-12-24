import { Field, FilledButton, WordAction } from '@clinic-os/ui';
import { useEffect, useState, type FormEvent } from 'react';
import type { LabOrderDetail, LabOrderSummary } from '../api/schemas';
import {
  createOrder,
  errorText,
  fetchEncounterOrders,
  fetchTests,
  type TestList,
} from './api-client';
import { ErrorNote, STATUS_LABEL } from './shared';

export interface OrderFormProps {
  encounterId: string;
  patientId?: string | null;
  onOrdered?: (order: LabOrderDetail) => void;
  /** Inside another screen that already has its one filled button. */
  plain?: boolean;
}

/** Pick tests and order them for one visit. Give it `key={encounterId}`. */
export function OrderForm({ encounterId, patientId, onOrdered, plain = false }: OrderFormProps) {
  const [list, setList] = useState<TestList | null>(null);
  const [orders, setOrders] = useState<LabOrderSummary[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([fetchTests(), fetchEncounterOrders(encounterId)])
      .then(([tests, visit]) => {
        if (!live) return;
        setList(tests);
        setOrders(visit.orders);
      })
      .catch((err: unknown) => {
        if (live) setError(errorText(err, 'Could not load lab tests.'));
      });
    return () => {
      live = false;
    };
  }, [encounterId]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { order } = await createOrder({
        encounter_id: encounterId,
        ...(patientId ? { patient_id: patientId } : {}),
        test_ids: picked,
        other_tests: other.trim() ? [other.trim()] : [],
      });
      setOrders((prev) => [order, ...prev]);
      setPicked([]);
      setOther('');
      onOrdered?.(order);
    } catch (err) {
      setError(errorText(err, 'Could not place the order. Nothing was ordered.'));
    } finally {
      setBusy(false);
    }
  };

  if (!list && !error) return null;
  const Submit = plain ? WordAction : FilledButton;
  return (
    <form
      data-lab-order-form=""
      aria-label="Order lab tests"
      onSubmit={(e) => void submit(e)}
      className="flex flex-col items-start gap-2 font-soma text-soma-md text-soma-ink"
    >
      <span className="font-semibold">Lab tests</span>
      {orders.map((o) => (
        <p key={o.id} className="text-soma-sm text-soma-muted">
          {`${STATUS_LABEL[o.status]}: ${o.test_names.join(', ')}`}
        </p>
      ))}
      {list?.can.order && (
        <>
          {list.tests.length > 0 && (
            <div className="flex max-h-48 w-full flex-col overflow-y-auto">
              {list.tests.map((t) => (
                <label
                  key={t.id}
                  className="flex min-h-[44px] shrink-0 items-center gap-2 md:min-h-[32px]"
                >
                  <input
                    type="checkbox"
                    className="accent-soma-pen"
                    checked={picked.includes(t.id)}
                    onChange={(e) =>
                      setPicked((prev) =>
                        e.target.checked ? [...prev, t.id] : prev.filter((x) => x !== t.id),
                      )
                    }
                  />
                  {t.name}
                </label>
              ))}
            </div>
          )}
          {!list.settings.own_test_list_only && (
            <Field
              label="Other test"
              maxLength={120}
              value={other}
              onChange={(e) => setOther(e.target.value)}
              className="w-full"
            />
          )}
          <Submit
            type="submit"
            busy={busy}
            busyLabel="Ordering"
            disabled={picked.length === 0 && !other.trim()}
          >
            Order tests
          </Submit>
        </>
      )}
      <ErrorNote text={error} />
    </form>
  );
}
