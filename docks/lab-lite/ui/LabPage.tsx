import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import {
  Area,
  Field,
  FilledButton,
  OfflineMessage,
  SkeletonRows,
  Table,
  Tabs,
  WordAction,
} from '@clinic-os/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  UuidParamSchema,
  type LabOrderDetail,
  type LabOrderSummary,
  type LabPermissions,
} from '../api/schemas';
import { errorText, fetchOrder, fetchOrders, fetchTests, type TestList } from './api-client';
import { NewOrder } from './NewOrder';
import { OrderPanel } from './OrderPanel';
import { ErrorNote, formatWhen, FULFILLMENT_LABEL, patientLabel, STATUS_LABEL } from './shared';
import { TestListPanel } from './TestListPanel';

const TABS: {
  id: string;
  label: string;
  match: (o: LabOrderSummary) => boolean;
}[] = [
  { id: 'all', label: 'All', match: () => true },
  {
    id: 'collect',
    label: 'To collect',
    match: (o) => o.status === 'ordered' && (o.fulfillment ?? 'in_clinic') === 'in_clinic',
  },
  {
    id: 'results',
    label: 'Results',
    match: (o) =>
      (o.fulfillment ?? 'in_clinic') === 'in_clinic' &&
      (o.status === 'collected' || o.status === 'resulted'),
  },
  {
    id: 'outside',
    label: 'Outside',
    match: (o) => o.fulfillment === 'outside',
  },
];

function nextStep(o: LabOrderSummary, can: LabPermissions): string {
  if (o.fulfillment === 'outside' && o.status === 'ordered') {
    if (can.order) return 'Mark done / attach';
    if (can.record) return 'Attach report';
    return 'View';
  }
  if (o.status === 'ordered' && can.record) return 'Collect sample';
  if (o.status === 'collected' && can.record) return 'Enter result';
  if (o.status === 'resulted' && can.share) return 'Tell patient';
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
  const [offline, setOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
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
    const change = () => setOffline(!navigator.onLine);
    window.addEventListener('online', change);
    window.addEventListener('offline', change);
    return () => {
      window.removeEventListener('online', change);
      window.removeEventListener('offline', change);
    };
  }, []);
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
    const tabDef = TABS.find((t) => t.id === id);
    return (orders ?? []).filter((o) => !tabDef || tabDef.match(o));
  };
  // Filtered here, not on the server, so a patient's name never lands in a web address.
  const words = search.trim().toLowerCase();
  const found = inTab(tab).filter(
    (o) => o.patient_name.toLowerCase().includes(words) || String(o.order_number) === words,
  );
  const shown = order && order.id === open ? order : null;

  if (testList) {
    return (
      <section
        data-dock-page="lab-lite"
        className="flex min-w-0 flex-1 flex-col gap-6 p-5 font-soma text-soma-md text-soma-ink"
      >
        <header className="flex flex-wrap items-center gap-6">
          <h1 className="mr-auto font-soma-head text-soma-title">Test list</h1>
          <WordAction onClick={() => setTestList(null)}>Back to orders</WordAction>
        </header>
        <OfflineMessage offline={offline} />
        <ErrorNote text={error} />
        <TestListPanel
          tests={testList.tests}
          sampleTypes={testList.settings.sample_types}
          onChanged={openTestList}
        />
      </section>
    );
  }

  const table = !orders ? (
    error ? (
      <WordAction onClick={() => void loadOrders()}>Try again</WordAction>
    ) : (
      <SkeletonRows rows={5} label="Loading lab orders" />
    )
  ) : found.length === 0 ? (
    <p role="status" className="text-soma-muted">
      {words ? 'No order matches this search.' : 'No orders here.'}
    </p>
  ) : (
    <Table
      caption="Lab orders"
      minWidth={620}
      rows={found}
      rowKey={(o) => o.id}
      columns={[
        { id: 'order', header: 'Order', cell: (o) => o.order_number },
        {
          id: 'patient',
          header: 'Patient',
          cell: (o) => <strong className="text-soma-lg font-semibold">{patientLabel(o)}</strong>,
        },
        { id: 'tests', header: 'Tests', cell: (o) => o.test_names.join(', ') },
        {
          id: 'stage',
          header: 'Stage',
          cell: (o) => (
            <div>
              {STATUS_LABEL[o.status]}
              <span className="block text-soma-sm text-soma-muted">
                {o.fulfillment === 'outside'
                  ? `${FULFILLMENT_LABEL.outside} · ${formatWhen(o.ordered_at)}`
                  : formatWhen(o.ordered_at)}
              </span>
            </div>
          ),
        },
        {
          id: 'next',
          header: 'Next step',
          numeric: true,
          cell: (o) => (
            <WordAction
              aria-label={`${can ? nextStep(o, can) : 'View'}, order ${o.order_number}`}
              aria-current={o.id === open ? 'true' : undefined}
              className={o.id === open ? 'underline' : ''}
              onClick={() => setOpen(o.id)}
            >
              {can ? nextStep(o, can) : 'View'}
            </WordAction>
          ),
        },
      ]}
    />
  );

  return (
    <section
      data-dock-page="lab-lite"
      className="flex min-w-0 flex-1 flex-col gap-4 p-5 font-soma text-soma-md text-soma-ink"
    >
      <header className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <h1 className="mr-auto font-soma-head text-soma-title">Lab</h1>
        <Field
          type="search"
          label="Search lab orders"
          placeholder="Patient or order number"
          autoComplete="off"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full sm:w-64"
        />
        {can?.edit_tests && <WordAction onClick={() => void openTestList()}>Test list</WordAction>}
        {can?.order && <FilledButton onClick={() => setOpen('new')}>New order</FilledButton>}
      </header>
      <OfflineMessage offline={offline} />
      <ErrorNote text={error} />

      <div className="flex flex-col items-stretch gap-6 lg:flex-row lg:items-start">
        <Tabs
          label="Lab orders by stage"
          className="flex-1"
          value={tab}
          onChange={setTab}
          tabs={TABS.map((t) => ({
            id: t.id,
            label: orders ? `${t.label}, ${inTab(t.id).length}` : t.label,
            content: table,
          }))}
        />

        {open && (
          <Area
            key={open}
            aria-label="Order details"
            className="soma-in order-first flex shrink-0 flex-col gap-2 lg:order-none lg:w-[380px]"
          >
            <WordAction className="self-end" onClick={() => setOpen(null)}>
              Close
            </WordAction>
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
              <SkeletonRows rows={3} label="Opening the order" />
            )}
          </Area>
        )}
      </div>
    </section>
  );
}
