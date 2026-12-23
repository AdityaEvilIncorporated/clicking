import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  UuidParamSchema,
  type LabOrderDetail,
  type LabOrderSummary,
  type LabPermissions,
  type OrderStatus,
} from '../api/schemas';
import { errorText, fetchOrder, fetchOrders, fetchTests, type TestList } from './api-client';
import { NewOrder } from './NewOrder';
import { OrderPanel } from './OrderPanel';
import {
  ErrorNote,
  FIELD,
  formatWhen,
  LINK_BUTTON,
  patientLabel,
  PRIMARY_BUTTON,
  STATUS_LABEL,
} from './shared';
import { TestListPanel } from './TestListPanel';

const TABS: { id: string; label: string; statuses: OrderStatus[] | null }[] = [
  { id: 'all', label: 'All', statuses: null },
  { id: 'collect', label: 'To collect', statuses: ['ordered'] },
  { id: 'results', label: 'Results', statuses: ['collected', 'resulted'] },
];
/** Rows drawn at first, and per "Show 20 more": long tables made the design freeze. */
const PAGE = 20;

function nextStep(status: OrderStatus, can: LabPermissions): string {
  if (status === 'ordered' && can.record) return 'Collect sample';
  if (status === 'collected' && can.record) return 'Enter result';
  if (status === 'resulted' && can.share) return 'Tell patient';
  return 'View';
}

/** `/lab-lite?order=<id>` opens that order (linked from the patient page). */
function orderFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const id = UuidParamSchema.safeParse(new URLSearchParams(window.location.search).get('order'));
  return id.success ? id.data : null;
}

/** One list with a status filter, and one panel for the picked order. */
export default function LabPage(_props: DockSlotProps = {}) {
  const [tab, setTab] = useState('all');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [orders, setOrders] = useState<LabOrderSummary[] | null>(null);
  const [can, setCan] = useState<LabPermissions | null>(null);
  /** An order id, `new` for the order form, or null for no panel. */
  const [open, setOpen] = useState<string | null>(orderFromUrl);
  const [order, setOrder] = useState<LabOrderDetail | null>(null);
  const [testList, setTestList] = useState<TestList | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request may fill the list or the panel.
  const listCall = useRef(0);
  const orderCall = useRef(0);

  const loadOrders = useCallback(async () => {
    const call = ++listCall.current;
    try {
      const res = await fetchOrders();
      if (call !== listCall.current) return;
      setOrders(res.orders);
      setCan(res.can);
      setError(null);
    } catch (err) {
      if (call === listCall.current) setError(errorText(err, 'Could not load lab orders.'));
    }
  }, []);

  const loadOrder = useCallback(async (id: string) => {
    const call = ++orderCall.current;
    try {
      const res = await fetchOrder(id);
      if (call === orderCall.current) setOrder(res.order);
    } catch (err) {
      if (call === orderCall.current) {
        setError(errorText(err, 'Could not open this order.'));
        setOpen(null);
      }
    }
  }, []);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);
  useEffect(() => {
    if (open && open !== 'new') void loadOrder(open);
  }, [loadOrder, open]);

  const openTestList = async () => {
    try {
      setTestList(await fetchTests());
      setError(null);
    } catch (err) {
      setError(errorText(err, 'Could not load the test list.'));
    }
  };
  const showSaved = (next: LabOrderDetail) => {
    orderCall.current += 1; // an older read must not replace the saved state
    setOrder(next);
    setOpen(next.id);
    void loadOrders();
  };

  const inTab = (id: string) => {
    const statuses = TABS.find((t) => t.id === id)?.statuses;
    return (orders ?? []).filter((o) => !statuses || statuses.includes(o.status));
  };
  // Filtered here, not on the server, so a patient's name never lands in a web address.
  const words = search.trim().toLowerCase();
  const found = inTab(tab).filter(
    (o) => o.patient_name.toLowerCase().includes(words) || String(o.order_number) === words,
  );
  const shown = order && order.id === open ? order : null;

  if (testList) {
    return (
      <main data-dock-page="lab-lite" className="flex flex-col gap-gutter-xl font-body">
        <header className="flex flex-wrap items-center gap-gutter-xl">
          <h1 className="mr-auto font-headline text-headline-lg text-light-on-surface">
            Test list
          </h1>
          <button type="button" className={LINK_BUTTON} onClick={() => setTestList(null)}>
            Back to orders
          </button>
        </header>
        <ErrorNote text={error} />
        <TestListPanel
          tests={testList.tests}
          sampleTypes={testList.settings.sample_types}
          onChanged={openTestList}
        />
      </main>
    );
  }

  return (
    <main data-dock-page="lab-lite" className="flex flex-col gap-gutter-lg font-body">
      <header className="flex flex-wrap items-center gap-x-gutter-xl gap-y-gutter-sm">
        <h1 className="mr-auto font-headline text-headline-lg text-light-on-surface">Lab</h1>
        <input
          type="search"
          aria-label="Search lab orders"
          placeholder="Patient or order number"
          autoComplete="off"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className={`${FIELD} max-w-[220px]`}
        />
        {can?.edit_tests && (
          <button type="button" className={LINK_BUTTON} onClick={() => void openTestList()}>
            Test list
          </button>
        )}
        {can?.order && (
          <button type="button" className={PRIMARY_BUTTON} onClick={() => setOpen('new')}>
            New order
          </button>
        )}
      </header>
      <ErrorNote text={error} />

      <div className="flex flex-col lg:flex-row gap-gutter-xl items-stretch lg:items-start">
        <div className="flex-1 min-w-0 flex flex-col gap-gutter-lg">
          <div className="flex gap-gutter-xl">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={t.id === tab}
                onClick={() => {
                  setTab(t.id);
                  setLimit(PAGE);
                }}
                className={`min-h-[38px] border-b-2 font-label text-title-md whitespace-nowrap ${
                  t.id === tab
                    ? 'border-clinical-teal text-light-on-surface'
                    : 'border-transparent text-light-on-surface-variant'
                }`}
              >
                {orders ? `${t.label}, ${inTab(t.id).length}` : t.label}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-left text-title-md font-normal tabular-nums">
              <thead className="bg-light-surface-container text-body-md text-light-on-surface-variant">
                <tr>
                  {['Order', 'Patient', 'Tests', 'Stage'].map((h) => (
                    <th key={h} scope="col" className="font-normal p-gutter-md">
                      {h}
                    </th>
                  ))}
                  <th scope="col" className="font-normal p-gutter-md text-right">
                    Next step
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant font-normal text-light-on-surface">
                {found.slice(0, limit).map((o) => (
                  <tr key={o.id} className={o.id === open ? 'bg-light-primary-container' : ''}>
                    <td className="px-gutter-md">{o.order_number}</td>
                    <th scope="row" className="px-gutter-md font-semibold">
                      {patientLabel(o)}
                    </th>
                    <td className="px-gutter-md">{o.test_names.join(', ')}</td>
                    <td className="px-gutter-md">
                      {STATUS_LABEL[o.status]}
                      <span className="block text-body-sm text-light-on-surface-variant">
                        {formatWhen(o.ordered_at)}
                      </span>
                    </td>
                    <td className="px-gutter-md text-right">
                      <button
                        type="button"
                        aria-label={`${can ? nextStep(o.status, can) : 'View'}, order ${o.order_number}`}
                        className={LINK_BUTTON}
                        onClick={() => setOpen(o.id)}
                      >
                        {can ? nextStep(o.status, can) : 'View'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {orders && found.length === 0 && (
            <p className="text-body-md text-light-on-surface-variant">
              {words ? 'No order matches this search.' : 'No orders here.'}
            </p>
          )}
          {found.length > limit && (
            <button
              type="button"
              className={`${LINK_BUTTON} self-start`}
              onClick={() => setLimit((n) => n + PAGE)}
            >
              {`Show ${PAGE} more`}
            </button>
          )}
        </div>

        {open && (
          <aside
            key={open}
            className="lg:w-[380px] shrink-0 order-first lg:order-none bg-light-surface-container p-gutter-xl flex flex-col gap-gutter-sm anim-surface-enter"
          >
            <button
              type="button"
              className={`${LINK_BUTTON} self-end -mt-gutter-md`}
              onClick={() => setOpen(null)}
            >
              Close
            </button>
            {open === 'new' ? (
              <NewOrder onOrdered={showSaved} />
            ) : shown && can ? (
              <OrderPanel
                order={shown}
                can={can}
                onSaved={showSaved}
                onRefused={() => {
                  void loadOrder(shown.id);
                  void loadOrders();
                }}
              />
            ) : (
              <p className="text-body-md text-light-on-surface-variant">Opening…</p>
            )}
          </aside>
        )}
      </div>
    </main>
  );
}
