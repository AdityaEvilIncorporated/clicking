import { useEffect, useState, type ReactNode } from 'react';
import { SkeletonRows, Tabs, WordAction } from '@clinic-os/ui';
import { Problem, Saved } from '../../components/bits';
import { SomaPage } from '../../components/SomaPage';
import {
  formatInrPaise,
  getAdminClinic,
  setClinicDockOverride,
  setClinicScribeLive,
  updateClinicSubscription,
  type AdminClinicDetail,
} from '../../lib/admin-api';
import { useAdminLevel } from '../../lib/admin-level';
import { BillingTab, type SubscriptionStatus } from './BillingTab';
import { ChecksSection } from './ChecksSection';
import { DetailsTab } from './DetailsTab';
import { GoogleScribeSection } from './GoogleScribeSection';
import { SafetyTab } from './SafetyTab';
import { SwitchboardTab } from './SwitchboardTab';
import { TeamTab } from './TeamTab';
import { WhatsAppSection } from './WhatsAppSection';

export interface ClinicDetailPageProps {
  clinicId: string;
  initialDetail?: AdminClinicDetail;
  onNavigate: (path: string) => void;
}

type DetailTab = 'switchboard' | 'details' | 'billing' | 'team' | 'safety';

const STATUS_WORDS = {
  trialing: 'Trial',
  active: 'Active',
  past_due: 'Past due',
  paused: 'Paused',
  cancelled: 'Cancelled',
} as const;

export function ClinicDetailPage({ clinicId, initialDetail, onNavigate }: ClinicDetailPageProps) {
  const canChange = useAdminLevel() === 'super_admin';
  const [detail, setDetail] = useState<AdminClinicDetail | null>(initialDetail ?? null);
  const [loading, setLoading] = useState(!initialDetail);
  const [tab, setTab] = useState<DetailTab>('switchboard');
  const [busyDock, setBusyDock] = useState<string | null>(null);
  const [busyScribe, setBusyScribe] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [subStatus, setSubStatus] = useState<SubscriptionStatus>(
    initialDetail?.subscription?.status ?? 'active',
  );

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const res = await getAdminClinic(clinicId);
      setDetail(res);
      setSubStatus(res.subscription?.status ?? 'active');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load clinic');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!initialDetail) void refresh();
  }, [clinicId, initialDetail]);

  async function toggleDock(dockId: string, enabled: boolean) {
    if (!detail) return;
    setBusyDock(dockId);
    setError(null);
    // Shown as changed at once; put back if the save fails.
    const previous = detail;
    setDetail({
      ...detail,
      docks: detail.docks.map((d) => (d.id === dockId ? { ...d, enabled, source: 'override' } : d)),
    });
    try {
      const res = await setClinicDockOverride(clinicId, dockId, {
        enabled,
        source: 'override',
      });
      const enabledSet = new Set(res.enabled_docks);
      setDetail((curr) =>
        curr
          ? {
              ...curr,
              docks: curr.docks.map((d) => ({
                ...d,
                enabled: enabledSet.has(d.id),
                source: d.id === dockId ? 'override' : d.source,
              })),
            }
          : curr,
      );
      setToast(`${dockId} switched ${enabled ? 'on' : 'off'}`);
    } catch (err) {
      setDetail(previous);
      setError(err instanceof Error ? err.message : 'Failed to update dock');
    } finally {
      setBusyDock(null);
    }
  }

  async function toggleScribeLive(nextLive: boolean) {
    if (!detail) return;
    setBusyScribe(true);
    setError(null);
    try {
      const res = await setClinicScribeLive(clinicId, nextLive);
      setDetail({
        ...detail,
        scribe: {
          ...detail.scribe,
          live: res.scribe.live,
          eval_run_id: res.scribe.eval_run_id,
        },
      });
      setToast(nextLive ? 'Voice prescription switched on' : 'Voice prescription switched off');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to change scribe state');
    } finally {
      setBusyScribe(false);
    }
  }

  async function saveSubscription(override?: {
    status: SubscriptionStatus;
    grace_days?: number;
    notice_note?: string | null;
    send_notice?: boolean;
  }) {
    setError(null);
    const body = override ?? { status: subStatus };
    try {
      const res = await updateClinicSubscription(clinicId, body);
      await refresh();
      const mailNote =
        res.mail === 'sent'
          ? ' Owner emailed.'
          : res.mail === 'failed'
            ? ' Could not send email to owner.'
            : res.mail === 'not_set_up'
              ? ' Email is not set up.'
              : '';
      if (body.grace_days !== undefined) {
        setToast(`Due notice saved (${body.grace_days} days).${mailNote}`);
      } else if (body.status === 'paused') {
        setToast(`Clinic paused.${mailNote}`);
      } else if (body.status === 'cancelled') {
        setToast(`Clinic cancelled.${mailNote}`);
      } else if (body.status === 'active') {
        setToast(`Access resumed.${mailNote}`);
      } else {
        setToast(`Status saved.${mailNote}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update subscription');
    }
  }

  const back = <WordAction onClick={() => onNavigate('/clinics')}>All clinics</WordAction>;

  if (!detail) {
    return (
      <SomaPage title="Clinic" action={back}>
        {loading ? (
          <SkeletonRows label="Loading the clinic" rows={6} />
        ) : (
          <Problem text={error ?? 'Clinic not found.'} onRetry={() => void refresh()} />
        )}
      </SomaPage>
    );
  }

  const readOnly = (content: ReactNode) => (
    <fieldset disabled={!canChange} className="contents">
      {content}
    </fieldset>
  );
  const status = detail.subscription?.status ?? 'active';

  return (
    <SomaPage title={detail.clinic.name} action={back}>
      <p className="bg-soma-band px-4 py-3 tabular-nums">
        <strong className="font-semibold">{STATUS_WORDS[status]}.</strong>{' '}
        {detail.clinic.city ?? 'India'}, {detail.deal?.name ?? 'no deal'} (
        {formatInrPaise(detail.deal?.monthly_price_paise ?? 0)}/mo),{' '}
        {detail.members.filter((m) => m.active).length} staff
      </p>
      <Saved text={toast} onClose={() => setToast(null)} />
      <Problem text={error} />
      {!canChange && (
        <p className="text-soma-muted">
          You can look at this clinic. Only a Super Admin can change it.
        </p>
      )}
      <Tabs
        label="Clinic"
        value={tab}
        onChange={setTab}
        tabs={[
          {
            id: 'switchboard',
            label: 'Features',
            content: (
              <div className="flex flex-col gap-6">
                {readOnly(
                  <SwitchboardTab
                    detail={detail}
                    busyDock={busyDock}
                    busyScribe={busyScribe}
                    toggleDock={toggleDock}
                    toggleScribeLive={toggleScribeLive}
                  />,
                )}
                <GoogleScribeSection
                  key={`google-${clinicId}`}
                  clinicId={clinicId}
                  canChange={canChange}
                  testCheck={detail.checks.find((check) => check.id === 'voice_test')}
                  onChecksChanged={(checks) => setDetail((now) => now && { ...now, checks })}
                />
                <WhatsAppSection
                  key={clinicId}
                  clinicId={clinicId}
                  canChange={canChange}
                  onOpenConnections={() => onNavigate('/system')}
                />
              </div>
            ),
          },
          {
            id: 'details',
            label: 'Details',
            content: readOnly(
              <DetailsTab
                detail={detail}
                onSaved={async (message) => {
                  await refresh();
                  setToast(message);
                }}
              />,
            ),
          },
          {
            id: 'billing',
            label: 'Deal and billing',
            content: readOnly(
              <BillingTab
                detail={detail}
                canChange={canChange}
                subStatus={subStatus}
                setSubStatus={setSubStatus}
                saveSubscription={saveSubscription}
                onDealSaved={async (message) => {
                  await refresh();
                  setToast(message);
                }}
              />,
            ),
          },
          {
            id: 'team',
            label: 'Team',
            content: readOnly(
              <TeamTab
                detail={detail}
                onChanged={async (message) => {
                  await refresh();
                  setToast(message);
                }}
              />,
            ),
          },
          {
            id: 'safety',
            label: 'Requests and safety',
            content: (
              <div className="flex flex-col gap-6">
                <ChecksSection
                  clinicId={clinicId}
                  checks={detail.checks}
                  canChange={canChange}
                  onChanged={(checks) => setDetail((now) => now && { ...now, checks })}
                />
                <SafetyTab detail={detail} />
              </div>
            ),
          },
        ]}
      />
    </SomaPage>
  );
}
