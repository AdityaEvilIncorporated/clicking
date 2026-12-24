import {
  FilledButton,
  Frame,
  MessageLine,
  OfflineMessage,
  OnOff,
  SkeletonRows,
  Table,
  WordAction,
  type FrameItem,
} from '@clinic-os/ui';
import { useEffect, useState } from 'react';
import {
  fetchOwnerAutopay,
  fetchOwnerOverview,
  formatInrFromPaise,
  updateOwnerDigest,
  type OwnerOverviewDto,
} from '../lib/owner-api';

export const OWNER_MENU: readonly FrameItem[] = [
  { id: 'reception', label: 'Front desk', href: '/reception' },
  { id: 'consult', label: 'Consultation', href: '/consult' },
  { id: 'patients', label: 'Patients', href: '/patients' },
  { id: 'overview', label: 'Overview', href: '/overview' },
  { id: 'docks', label: 'Features and plan', href: '/docks' },
  { id: 'settings', label: 'Settings', href: '/settings' },
];

export interface OwnerOverviewPageProps {
  onNavigate?: (path: string) => void;
  /** Optional preloaded state for isolated SSR / unit tests. */
  initialState?: OwnerOverviewDto;
}

export function OwnerOverviewPage({ onNavigate, initialState }: OwnerOverviewPageProps) {
  const [data, setData] = useState<OwnerOverviewDto | null>(initialState ?? null);
  const [loading, setLoading] = useState(!initialState);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savingDigest, setSavingDigest] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [autopayWaits, setAutopayWaits] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );

  const go = (path: string) => {
    if (onNavigate) {
      onNavigate(path);
      return;
    }
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  };

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (initialState) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const overviewData = await fetchOwnerOverview();
        if (!cancelled) setData(overviewData);
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load clinic overview');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialState, attempt]);

  // One line while autopay terms wait for the owner (T-132). Nobody else is asked, or told.
  const isOwner = data?.role === 'owner';
  useEffect(() => {
    if (!isOwner) return;
    let cancelled = false;
    fetchOwnerAutopay().then(
      ({ waiting }) => {
        if (!cancelled) setAutopayWaits(waiting !== null);
      },
      () => undefined, // Features and plan says so when autopay does not load.
    );
    return () => {
      cancelled = true;
    };
  }, [isOwner]);

  const canEditDigest = (data?.role ?? 'owner') === 'owner';
  const dailyVolume = data?.daily_volume ?? [];
  const maxDailyCount = Math.max(1, ...dailyVolume.map((d) => d.count));
  const diagnoses = data?.top_diagnoses ?? [];
  const maxDiagnosis = Math.max(1, ...diagnoses.map((d) => d.count));

  const handleToggleDigest = async (next: boolean) => {
    if (!canEditDigest || savingDigest) return;
    setSavingDigest(true);
    setErrorMsg(null);
    setToastMsg(null);
    const prev = data?.digest_enabled ?? false;
    setData((curr) => (curr ? { ...curr, digest_enabled: next } : curr));
    try {
      const saved = await updateOwnerDigest(next);
      setData((curr) => (curr ? { ...curr, digest_enabled: saved } : curr));
      setToastMsg(saved ? 'Nightly summary is on.' : 'Nightly summary is off.');
    } catch (err) {
      setData((curr) => (curr ? { ...curr, digest_enabled: prev } : curr));
      setErrorMsg(err instanceof Error ? err.message : 'Could not save that choice.');
    } finally {
      setSavingDigest(false);
    }
  };

  const count = new Intl.NumberFormat('en-IN');
  const delta = data?.patients_seen_delta_pct ?? null;
  const moneyTracked = Boolean(data?.fee_tally_available || data?.total_collections_paise);
  const rows = data
    ? [
        {
          label: 'Patients',
          value: count.format(data.patients_seen),
          note: delta === null ? '' : `${delta >= 0 ? '+' : ''}${delta}% on the 7 days before`,
        },
        {
          label: 'Collected',
          value: moneyTracked ? formatInrFromPaise(data.total_collections_paise) : 'Not tracked',
          note: moneyTracked ? '' : 'Turn on Billing to track money',
        },
        ...(moneyTracked
          ? [
              { label: 'Paid by UPI', value: `${data.upi_pct}%`, note: '' },
              { label: 'Paid in cash', value: `${data.cash_pct}%`, note: '' },
            ]
          : []),
        {
          label: 'Average wait',
          value: data.avg_wait_minutes > 0 ? `${data.avg_wait_minutes} min` : 'No data yet',
          note: 'Check-in to approved prescription',
        },
        {
          label: 'Written by voice',
          value: `${data.scribe_adoption_pct}%`,
          note: `${data.scribe_consults} of ${data.patients_seen} consultations`,
        },
      ]
    : [];

  return (
    <Frame
      items={OWNER_MENU}
      current="overview"
      onNavigate={go}
      {...(data?.clinic?.name ? { clinicName: data.clinic.name } : {})}
    >
      <OfflineMessage offline={isOffline} />
      <main className="flex min-w-0 flex-col gap-8 p-6">
        <h1 className="font-soma-head text-[28px] font-bold leading-tight">Last 7 days</h1>

        {autopayWaits && (
          <MessageLine lead="Autopay is waiting for your approval.">
            <WordAction onClick={() => go('/docks')}>See the terms</WordAction>
          </MessageLine>
        )}

        {errorMsg && (
          <div>
            <MessageLine tone="danger" lead={errorMsg} />
            {!data && (
              <FilledButton onClick={() => setAttempt((n) => n + 1)}>Try again</FilledButton>
            )}
          </div>
        )}

        {loading ? (
          <SkeletonRows rows={5} label="Loading the overview" />
        ) : data ? (
          <>
            {data.patients_seen === 0 && (
              <MessageLine lead="No visits in the last 7 days.">
                Numbers appear here after the first one.
              </MessageLine>
            )}
            <Table
              caption="Last 7 days"
              className="max-w-[620px]"
              minWidth={300}
              rows={rows}
              rowKey={(r) => r.label}
              columns={[
                {
                  id: 'label',
                  header: 'Measure',
                  cell: (r) => <strong className="font-semibold">{r.label}</strong>,
                },
                { id: 'value', header: 'These 7 days', numeric: true, cell: (r) => r.value },
                {
                  id: 'note',
                  header: '',
                  cell: (r) => <span className="text-soma-sm text-soma-muted">{r.note}</span>,
                },
              ]}
            />

            <div className="flex flex-wrap gap-x-14 gap-y-8 tabular-nums">
              <section className="min-w-0 flex-[1_1_300px]">
                <h2 className="pb-3 text-soma-h2 font-semibold">Patients each day</h2>
                <ul className="flex h-[220px] items-end gap-3">
                  {dailyVolume.map((day) => (
                    <li key={day.date} className="flex flex-1 flex-col items-center gap-1">
                      <span>{day.count}</span>
                      <span
                        aria-hidden="true"
                        className="w-full max-w-[44px] bg-soma-pen"
                        style={{ height: Math.round((day.count / maxDailyCount) * 160) }}
                      />
                      <span className="text-soma-muted">{day.day_label}</span>
                    </li>
                  ))}
                </ul>
              </section>
              <section className="min-w-0 flex-[1_1_300px]">
                <h2 className="pb-3 text-soma-h2 font-semibold">Most common diagnoses</h2>
                {diagnoses.length === 0 ? (
                  <p className="text-soma-muted">No approved diagnoses in the last 7 days.</p>
                ) : (
                  <ul>
                    {diagnoses.map((diag) => (
                      <li key={diag.text} className="flex min-h-[40px] items-center gap-3">
                        <span className="w-2/5 break-words">{diag.text}</span>
                        <span aria-hidden="true" className="flex-1">
                          <span
                            className="block h-3.5 bg-soma-pen"
                            style={{ width: `${(diag.count / maxDiagnosis) * 100}%` }}
                          />
                        </span>
                        <span className="w-20 text-right">
                          {diag.count} ({diag.pct}%)
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>

            <div className="max-w-[440px]">
              <OnOff
                label="Nightly summary on WhatsApp at 9"
                checked={Boolean(data.digest_enabled)}
                disabled={!canEditDigest || savingDigest}
                onChange={(next) => void handleToggleDigest(next)}
              />
              <p className="text-soma-sm text-soma-muted">
                Messages are not being sent yet. Your choice is saved.
              </p>
              {toastMsg && <MessageLine lead={toastMsg} />}
            </div>
          </>
        ) : null}
      </main>
    </Frame>
  );
}
