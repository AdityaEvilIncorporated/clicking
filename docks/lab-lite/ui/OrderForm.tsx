import { useEffect, useState, type FormEvent } from 'react';
import type { LabOrderDetail, LabOrderSummary } from '../api/schemas';
import {
  createOrder,
  errorText,
  fetchEncounterOrders,
  fetchTests,
  type TestList,
} from './api-client';
import { ErrorNote, FIELD, PRIMARY_BUTTON, STATUS_LABEL } from './shared';

export interface OrderFormProps {
  encounterId: string;
  patientId?: string | null;
  onOrdered?: (order: LabOrderDetail) => void;
}

/** Pick tests and order them for one visit. Give it `key={encounterId}`. */
export function OrderForm({ encounterId, patientId, onOrdered }: OrderFormProps) {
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
  return (
    <form
      data-lab-order-form=""
      aria-label="Order lab tests"
      onSubmit={(e) => void submit(e)}
      className="flex flex-col gap-gutter-sm"
    >
      <span className="font-label text-label-lg text-light-on-surface">Lab tests</span>
      {orders.map((o) => (
        <p key={o.id} className="font-body text-body-sm text-light-on-surface-variant">
          {`${STATUS_LABEL[o.status]}: ${o.test_names.join(', ')}`}
        </p>
      ))}
      {list?.can.order && (
        <>
          {list.tests.length > 0 && (
            <div className="max-h-48 overflow-y-auto flex flex-col">
              {list.tests.map((t) => (
                <label
                  key={t.id}
                  className="flex items-center gap-gutter-sm min-h-[32px] font-body text-body-md text-light-on-surface"
                >
                  <input
                    type="checkbox"
                    className="accent-clinical-teal"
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
            <input
              aria-label="Other test"
              placeholder="Other test"
              maxLength={120}
              value={other}
              onChange={(e) => setOther(e.target.value)}
              className={FIELD}
            />
          )}
          <button
            type="submit"
            disabled={busy || (picked.length === 0 && !other.trim())}
            className={PRIMARY_BUTTON}
          >
            {busy ? 'Ordering…' : 'Order tests'}
          </button>
        </>
      )}
      <ErrorNote text={error} />
    </form>
  );
}
