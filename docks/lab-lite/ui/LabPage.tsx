import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  UuidParamSchema,
  type LabOrderDetail,
  type LabOrderSummary,
  type LabPermissions,
  type OrderFilter,
} from '../api/schemas';
import { errorText, fetchOrder, fetchOrders, fetchTests, type TestList } from './api-client';
import { OrderPanel } from './OrderPanel';
import { ErrorNote, FIELD, formatWhen, LINK_BUTTON, STATUS_LABEL } from './shared';
import { TestListPanel } from './TestListPanel';

const FILTERS: [OrderFilter, string][] = [
  ['open', 'To do'],
  ['ordered', STATUS_LABEL.ordered],
  ['collected', STATUS_LABEL.collected],
  ['resulted', STATUS_LABEL.resulted],
  ['shared', STATUS_LABEL.shared],
  ['cancelled', STATUS_LABEL.cancelled],
];

/** `/lab-lite?order=<id>` opens that order (linked from the patient page). */
function orderFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const id = UuidParamSchema.safeParse(new URLSearchParams(window.location.search).get('order'));
  return id.success ? id.data : null;
}

/** One list with a status filter, and the picked order beside it. */
export default function LabPage(_props: DockSlotProps = {}) {
  const [filter, setFilter] = useState<OrderFilter>('open');
  const [orders, setOrders] = useState<LabOrderSummary[] | null>(null);
  const [can, setCan] = useState<LabPermissions | null>(null);
  const [selected, setSelected] = useState<string | null>(orderFromUrl);
  const [order, setOrder] = useState<LabOrderDetail | null>(null);
  const [testList, setTestList] = useState<TestList | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request may fill the list or the panel.
  const listCall = useRef(0);
  const orderCall = useRef(0);

  const loadOrders = useCallback(async () => {
    const call = ++listCall.current;
    try {
      const res = await fetchOrders(filter);
      if (call !== listCall.current) return;
      setOrders(res.orders);
      setCan(res.can);
      setError(null);
    } catch (err) {
      if (call === listCall.current) setError(errorText(err, 'Could not load lab orders.'));
    }
  }, [filter]);

  const loadOrder = useCallback(async (id: string) => {
    const call = ++orderCall.current;
    try {
      const res = await fetchOrder(id);
      if (call === orderCall.current) setOrder(res.order);
    } catch (err) {
      if (call === orderCall.current) setError(errorText(err, 'Could not open this order.'));
    }
  }, []);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);
  useEffect(() => {
    if (selected) void loadOrder(selected);
  }, [loadOrder, selected]);

  const openTestList = async () => {
    try {
      setTestList(await fetchTests());
    } catch (err) {
      setError(errorText(err, 'Could not load the test list.'));
    }
  };

  const shown = order && order.id === selected ? order : null;
  return (
    <main
      data-dock-page="lab-lite"
      className="max-w-6xl w-full mx-auto flex flex-col gap-gutter-xl font-body"
    >
      <header className="flex items-center justify-between gap-gutter-lg">
        <h1 className="font-headline text-headline-lg text-light-on-surface">
          {testList ? 'Test list' : 'Lab'}
        </h1>
        {testList ? (
          <button type="button" className={LINK_BUTTON} onClick={() => setTestList(null)}>
            Back to orders
          </button>
        ) : (
          can?.edit_tests && (
            <button type="button" className={LINK_BUTTON} onClick={() => void openTestList()}>
              Test list
            </button>
          )
        )}
      </header>
      <ErrorNote text={error} />

      {testList ? (
        <TestListPanel
          tests={testList.tests}
          sampleTypes={testList.settings.sample_types}
          onChanged={openTestList}
        />
      ) : (
        <div className="grid lg:grid-cols-2 gap-section items-start">
          <div className="flex flex-col gap-gutter-md">
            <label className="flex items-center gap-gutter-md font-label text-label-lg text-light-on-surface">
              Show
              <select
                value={filter}
                onChange={(e) => {
                  setOrders(null);
                  setFilter(e.target.value as OrderFilter);
                }}
                className={`${FIELD} max-w-[220px]`}
              >
                {FILTERS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {orders?.length === 0 && (
              <p className="text-body-md text-light-on-surface-variant py-gutter-lg">
                {filter === 'open'
                  ? 'Nothing to do. Doctors order tests from the consultation screen.'
                  : 'No orders here.'}
              </p>
            )}
            <ul className="divide-y divide-light-outline-variant">
              {orders?.map((o) => (
                <li key={o.id}>
                  <button
                    type="button"
                    aria-current={o.id === selected ? 'true' : undefined}
                    onClick={() => setSelected(o.id)}
                    className={`w-full text-left p-gutter-md flex justify-between gap-gutter-lg text-body-md ${
                      o.id === selected
                        ? 'bg-light-primary-container'
                        : 'hover:bg-light-surface-container'
                    }`}
                  >
                    <span>
                      <strong className="block text-light-on-surface">{o.patient_name}</strong>
                      <span className="text-light-on-surface-variant">
                        {o.test_names.join(', ')}
                      </span>
                    </span>
                    <span className="text-right shrink-0 text-light-on-surface-variant">
                      <span className="block text-light-on-surface">{STATUS_LABEL[o.status]}</span>
                      {formatWhen(o.ordered_at)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="bg-light-surface p-gutter-xl min-h-[200px]">
            {shown && can ? (
              <OrderPanel
                key={shown.id}
                order={shown}
                can={can}
                onSaved={(next) => {
                  orderCall.current += 1; // an older read must not replace the saved state
                  setOrder(next);
                  void loadOrders();
                }}
                onRefused={() => {
                  void loadOrder(shown.id);
                  void loadOrders();
                }}
              />
            ) : (
              <p className="text-body-md text-light-on-surface-variant">
                {selected ? 'Opening…' : 'Pick an order to see it here.'}
              </p>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
