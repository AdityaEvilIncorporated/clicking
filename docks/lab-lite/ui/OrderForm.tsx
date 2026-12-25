import { Field, FilledButton, WordAction } from '@clinic-os/ui';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { LabOrderDetail, LabOrderSummary, OrderFulfillment } from '../api/schemas';
import {
  createOrder,
  errorText,
  fetchEncounterOrders,
  fetchTests,
  type TestList,
} from './api-client';
import { ErrorNote, FULFILLMENT_LABEL, STATUS_LABEL } from './shared';

export interface OrderFormProps {
  encounterId: string;
  patientId?: string | null;
  suggestedTests?: readonly string[];
  onSyncTests?: (testNames: string[]) => void;
  onOrdered?: (order: LabOrderDetail) => void;
  /** Inside another screen that already has its one filled button. */
  plain?: boolean;
}

function parseOtherTests(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\n]+/)) {
    const name = part.trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= 10) break;
  }
  return out;
}

/** Pick tests and order them for one visit. Give it `key={encounterId}`. */
export function OrderForm({
  encounterId,
  patientId,
  suggestedTests,
  onSyncTests,
  onOrdered,
  plain = false,
}: OrderFormProps) {
  const [list, setList] = useState<TestList | null>(null);
  const [orders, setOrders] = useState<LabOrderSummary[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [other, setOther] = useState('');
  const [fulfillment, setFulfillment] = useState<OrderFulfillment>('in_clinic');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initialized = useRef(false);

  useEffect(() => {
    let live = true;
    Promise.all([fetchTests(), fetchEncounterOrders(encounterId)])
      .then(([tests, visit]) => {
        if (!live) return;
        setList(tests);
        setOrders(visit.orders);
        if (!initialized.current) {
          initialized.current = true;
          if (tests.settings.has_in_clinic_lab === false) {
            setFulfillment('outside');
          }
          if (suggestedTests && suggestedTests.length > 0) {
            const byName = new Map(tests.tests.map((t) => [t.name.trim().toLowerCase(), t.id]));
            const matchedIds: string[] = [];
            const unmatched: string[] = [];
            const seenNames = new Set<string>();
            for (const rawName of suggestedTests) {
              const name = rawName.trim();
              const key = name.toLowerCase();
              if (!name || seenNames.has(key)) continue;
              seenNames.add(key);
              const matchId = byName.get(key);
              if (matchId) {
                matchedIds.push(matchId);
              } else if (!tests.settings.own_test_list_only) {
                unmatched.push(name);
              }
            }
            if (matchedIds.length > 0) setPicked(matchedIds);
            if (unmatched.length > 0) setOther(unmatched.join(', '));
          }
        }
      })
      .catch((err: unknown) => {
        if (live) setError(errorText(err, 'Could not load lab tests.'));
      });
    return () => {
      live = false;
    };
  }, [encounterId, suggestedTests]);

  const otherList = parseOtherTests(other);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { order } = await createOrder({
        encounter_id: encounterId,
        ...(patientId ? { patient_id: patientId } : {}),
        test_ids: picked,
        other_tests: otherList,
        ...(fulfillment === 'outside' ? { fulfillment: 'outside' as const } : {}),
      });
      setOrders((prev) => [order, ...prev]);
      setPicked([]);
      setOther('');
      onSyncTests?.(order.test_names);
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
          {o.fulfillment === 'outside'
            ? `${FULFILLMENT_LABEL.outside} · ${STATUS_LABEL[o.status]}: ${o.test_names.join(', ')}`
            : `${STATUS_LABEL[o.status]}: ${o.test_names.join(', ')}`}
        </p>
      ))}
      {list?.can.order && (
        <>
          <fieldset className="flex flex-wrap gap-x-5 gap-y-1">
            <legend className="sr-only">Where will the test be done?</legend>
            {(['in_clinic', 'outside'] as const).map((option) => (
              <label
                key={option}
                className="flex min-h-[44px] shrink-0 items-center gap-2 md:min-h-[32px]"
              >
                <input
                  type="radio"
                  name={`lab-fulfillment-${encounterId}`}
                  className="accent-soma-pen"
                  value={option}
                  checked={fulfillment === option}
                  onChange={() => setFulfillment(option)}
                />
                {FULFILLMENT_LABEL[option]}
              </label>
            ))}
          </fieldset>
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
              maxLength={300}
              value={other}
              onChange={(e) => setOther(e.target.value)}
              className="w-full"
            />
          )}
          <Submit
            type="submit"
            busy={busy}
            busyLabel="Ordering"
            disabled={picked.length === 0 && otherList.length === 0}
          >
            Order tests
          </Submit>
        </>
      )}
      <ErrorNote text={error} />
    </form>
  );
}
