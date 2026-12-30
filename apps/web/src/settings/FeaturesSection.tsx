import { MessageLine, SkeletonRows, Table, WordAction, type TableColumn } from '@clinic-os/ui';
import { useEffect, useState } from 'react';
import {
  fetchOwnerDocksPlan,
  formatIstDate,
  formatPlanPrice,
  type OwnerDockCatalogItemDto,
  type OwnerDockRequestDto,
  type OwnerDocksPlanDto,
  type OwnerUsageMeterDto,
} from '../lib/owner-api';
import { webDocks } from '../docks.gen';
import { AutopaySection } from './AutopaySection';
import { BillsSection } from './BillsSection';
import { PaySection } from './PaySection';
import { RequestDialog, type RequestTarget } from './RequestDialog';
import { SectionTitle } from './SectionTitle';

const count = new Intl.NumberFormat('en-IN');

function meterLabel(m: OwnerUsageMeterDto): string {
  if (m.dock_name === 'Ambient scribe' || m.dock_name === 'Ambient AI Scribe') return 'AI Scribe';
  if (m.dock_name === 'WhatsApp delivery') return 'WhatsApp Rx';
  const dock = webDocks.find((d) => d.manifest.id === m.dock_id);
  const named = dock?.manifest.meters.find((x) => x.key === m.meter_key);
  return named?.label ?? m.dock_name;
}

function Meter({ meter }: { meter: OwnerUsageMeterDto }) {
  const { used, limit } = meter;
  const pct = limit && limit > 0 ? Math.round((used / limit) * 100) : 0;
  const note = pct >= 100 ? 'Used up.' : pct >= 80 ? 'Nearly used up.' : '';
  return (
    <li className={pct >= 100 ? 'text-soma-red' : pct >= 80 ? 'text-soma-amber' : 'text-soma-ink'}>
      {meterLabel(meter)}:{' '}
      {limit === null
        ? `${count.format(used)} used, no limit.`
        : `${count.format(used)} of ${count.format(limit)} used. ${note}`}
    </li>
  );
}

function statusWords(dock: OwnerDockCatalogItemDto): string {
  if (dock.status === 'active') return 'On';
  if (dock.status === 'trial') return `Trial, ${dock.trial_days_left ?? 7} days left`;
  return dock.tier === 'shell' ? 'Not built yet' : 'Off';
}

const REQUEST_WORDS: Record<OwnerDockRequestDto['status'], string> = {
  open: 'Reviewing',
  approved: 'Approved',
  declined: 'Declined',
};

export interface FeaturesSectionProps {
  initialPlan?: OwnerDocksPlanDto | undefined;
  notify: (message: string) => void;
  onNavigate: (path: string) => void;
}

/** What the clinic has, its own deal, and what it has asked for. */
export function FeaturesSection({ initialPlan, notify, onNavigate }: FeaturesSectionProps) {
  const [data, setData] = useState<OwnerDocksPlanDto | null>(initialPlan ?? null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [target, setTarget] = useState<RequestTarget | null>(null);
  const [opened, setOpened] = useState(0);

  useEffect(() => {
    if (initialPlan) return;
    let cancelled = false;
    setError(null);
    fetchOwnerDocksPlan().then(
      (plan) => {
        if (!cancelled) setData(plan);
      },
      (err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load features and plan');
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [initialPlan, attempt]);

  const title = <SectionTitle>Features and plan</SectionTitle>;
  if (!data) {
    return (
      <section id="set-features" className="flex flex-col gap-4">
        {title}
        {error ? (
          <>
            <MessageLine tone="danger" lead={error} />
            <div>
              <WordAction onClick={() => setAttempt((n) => n + 1)}>Try again</WordAction>
            </div>
          </>
        ) : (
          <SkeletonRows label="Loading features and plan" />
        )}
      </section>
    );
  }

  const canRequest = data.role === 'owner' || data.role === 'doctor';
  const plan = data.subscription?.plan ?? null;
  const renewsOn = plan?.renews_on ?? data.subscription?.ends_at;

  const ask = (next: RequestTarget) => {
    setOpened((n) => n + 1);
    setTarget(next);
  };
  const askForSomethingElse = () => {
    const free = data.docks.filter((d) => !d.has_open_request);
    const pick =
      free.find((d) => d.id === 'specialty-packs') ??
      free.find((d) => d.status === 'locked') ??
      free[0] ??
      data.docks[0];
    ask({ custom: true, dockId: pick?.id ?? '' });
  };

  const sent = (request: OwnerDockRequestDto, dockId: string) => {
    setData((prev) =>
      prev
        ? {
            ...prev,
            requests: [request, ...prev.requests],
            docks: prev.docks.map((d) => (d.id === dockId ? { ...d, has_open_request: true } : d)),
          }
        : prev,
    );
    setTarget(null);
    notify('Feature request sent');
  };

  const featureColumns: TableColumn<OwnerDockCatalogItemDto>[] = [
    {
      id: 'feature',
      header: 'Feature',
      cell: (d) => (
        <>
          <strong className="font-semibold">{d.name}</strong>
          <span className="block text-soma-sm text-soma-muted">{d.description}</span>
        </>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      cell: (d) => (
        <>
          {statusWords(d)}
          {d.status === 'active' ? (
            <span className="block text-soma-sm text-soma-muted">
              {d.source === 'override' || !plan ? 'Enabled for clinic' : `Included in ${plan.name}`}
            </span>
          ) : null}
        </>
      ),
    },
    {
      id: 'ask',
      header: 'Request',
      numeric: true,
      cell: (d) => {
        if (d.status === 'active') return null;
        if (d.has_open_request) return <span className="text-soma-muted">Request sent</span>;
        if (!canRequest) return null;
        return (
          <WordAction
            aria-label={`${d.status === 'trial' ? 'Ask to keep' : 'Ask for'} ${d.name}`}
            onClick={() => ask({ custom: false, dockId: d.id })}
          >
            {d.status === 'trial' ? 'Ask to keep it' : 'Ask for this'}
          </WordAction>
        );
      },
    },
  ];

  const requestColumns: TableColumn<OwnerDockRequestDto>[] = [
    { id: 'feature', header: 'Feature', cell: (r) => r.dock_name },
    { id: 'asked', header: 'Asked on', cell: (r) => formatIstDate(r.created_at) },
    { id: 'note', header: 'Note', cell: (r) => r.note ?? '' },
    { id: 'status', header: 'Status', cell: (r) => REQUEST_WORDS[r.status] },
  ];

  return (
    <section id="set-features" className="flex flex-col gap-4">
      {title}
      <div>
        {plan ? (
          <p className="text-soma-lg tabular-nums">
            <strong className="font-semibold">{`${plan.name}, ${formatPlanPrice(plan)}`}</strong>
            {renewsOn ? `, renews ${formatIstDate(renewsOn)}` : ''}
          </p>
        ) : (
          <p className="text-soma-lg">
            {data.role === 'owner'
              ? 'No plan is set for your clinic yet. Contact us for pricing.'
              : 'Only the clinic’s owner can see the plan and its price.'}
          </p>
        )}
        {data.meters.length > 0 ? (
          <ul className="tabular-nums">
            {data.meters.map((m) => (
              <Meter key={`${m.dock_id}:${m.meter_key}`} meter={m} />
            ))}
          </ul>
        ) : null}
      </div>
      {data.role === 'owner' ? (
        <>
          <PaySection />
          <AutopaySection />
          <BillsSection />
          <div>
            <WordAction onClick={() => onNavigate('/agreement')}>
              Your agreement with AnAtom
            </WordAction>
          </div>
        </>
      ) : null}
      {data.docks.length === 0 ? (
        <p className="text-soma-muted">No optional features are available yet.</p>
      ) : (
        <Table caption="Features" columns={featureColumns} rows={data.docks} rowKey={(d) => d.id} />
      )}
      {!canRequest ? (
        <p className="text-soma-muted">Only the owner or a doctor can ask for features.</p>
      ) : null}
      <h2 className="text-soma-h2 font-semibold">Your requests</h2>
      {data.requests.length === 0 ? (
        <p className="text-soma-muted">You have not asked for anything yet.</p>
      ) : (
        <Table
          caption="Your requests"
          columns={requestColumns}
          rows={data.requests}
          rowKey={(r) => r.id}
        />
      )}
      <div className="flex flex-wrap gap-6">
        {canRequest ? (
          <WordAction onClick={askForSomethingElse}>Ask for something else</WordAction>
        ) : null}
        <WordAction onClick={() => onNavigate('/overview')}>Clinic overview</WordAction>
      </div>
      <RequestDialog
        key={opened}
        target={target}
        docks={data.docks}
        onClose={() => setTarget(null)}
        onSent={sent}
      />
    </section>
  );
}
