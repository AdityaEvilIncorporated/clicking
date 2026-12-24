import {
  cn,
  Dialog,
  DockToggleSwitch,
  FilledButton,
  LiveSidebarPreview,
  WordAction,
  type SidebarPreviewItem,
} from '@clinic-os/ui';
import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import type { AdminClinicDetail } from '../../lib/admin-api';

const SIDEBAR_LABELS: Record<string, string> = {
  'ambient-scribe': 'Consult (Scribe)',
  'reception-queue': 'Front Desk',
  'templates-formulary': 'Templates',
  'fee-tally': 'Billing',
  billing: 'Billing Pro',
  appointments: 'Appointments',
  'mini-pharmacy': 'Mini Pharmacy',
  'lab-lite': 'Lab Lite',
  analytics: 'Overview',
  'hello-dock': 'Hello dock',
};

/** What the doctor stops seeing inside the consultation, said before the switch goes off. */
const GONE_FROM_CONSULT: Record<string, string> = {
  'vitals-panel': 'The doctor will not see vitals in the consultation.',
  'lab-lite': 'The doctor will not see lab orders or results in the consultation.',
};

export interface SwitchboardTabProps {
  detail: AdminClinicDetail;
  busyDock: string | null;
  busyScribe: boolean;
  toggleDock: (dockId: string, enabled: boolean) => Promise<void>;
  toggleScribeLive: (nextLive: boolean) => Promise<void>;
}

export function SwitchboardTab({
  detail,
  busyDock,
  busyScribe,
  toggleDock,
  toggleScribeLive,
}: SwitchboardTabProps) {
  const latestEval = detail.scribe.latest_eval;
  const gatePassed = Boolean(latestEval?.passes_gate);
  const canTurnOnScribe = gatePassed || detail.scribe.live;
  const [askOff, setAskOff] = useState<AdminClinicDetail['docks'][number] | null>(null);
  // The sample feature that proves the framework is not for a clinic.
  const shown = detail.docks.filter((d) => d.id !== 'hello-dock' || d.enabled);

  const previewItems: SidebarPreviewItem[] = [
    ...detail.docks
      .filter((d) => SIDEBAR_LABELS[d.id] || d.enabled)
      .slice(0, 10)
      .map((d) => ({
        id: d.id,
        label: SIDEBAR_LABELS[d.id] ?? d.name,
        enabled: d.enabled,
        active: d.id === 'ambient-scribe',
      })),
    { id: 'patients', label: 'Patients', enabled: true, core: true },
    { id: 'settings', label: 'Settings', enabled: true, core: true },
  ];

  return (
    <section className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-start">
      <div className="lg:col-span-8 flex flex-col gap-gutter-md">
        {/* Ambient Scribe T-021 Eval Gate Card */}
        <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg flex flex-col gap-gutter-sm shadow-card">
          <div className="flex items-center justify-between gap-gutter-md">
            <div className="flex items-center gap-gutter-sm">
              <div className="w-8 h-8 rounded-lg bg-ai-indigo-soft text-ai-indigo flex items-center justify-center">
                <Sparkles className="w-4 h-4" aria-hidden="true" />
              </div>
              <div>
                <p className="font-title text-title-md text-light-on-surface">
                  Ambient Scribe Live Gate (T-021)
                </p>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  {latestEval
                    ? `Latest: ${latestEval.dataset} · ${latestEval.provider} (${latestEval.ai_mode}) · F1 ${(latestEval.f1 * 100).toFixed(1)}% · ${latestEval.hallucinated_rows} hallucinated`
                    : 'No eval run recorded for this clinic yet'}
                </p>
              </div>
            </div>
            <span
              className={cn(
                'px-gutter-sm py-0.5 rounded-full font-label text-label-sm shrink-0',
                gatePassed
                  ? 'bg-safety-green-bg text-on-safety-green-bg'
                  : 'bg-safety-amber-bg text-on-safety-amber-bg',
              )}
            >
              {gatePassed ? 'Gate Passed' : 'Gate Blocked'}
            </span>
          </div>

          <DockToggleSwitch
            id="scribe-live-switch"
            label="Ambient Scribe Live"
            description={
              gatePassed
                ? '0% hallucinated doses and >= 92% drug F1 verified on owner clips.'
                : 'Stays disabled until T-021 eval gate passes on owner clips (India Vertex/Bedrock).'
            }
            checked={detail.scribe.live}
            disabled={busyScribe || !canTurnOnScribe}
            onChange={(next) => void toggleScribeLive(next)}
          />
        </div>

        <p className="font-body text-body-sm text-light-on-surface-variant">
          Safety checks, consent, the doctor&apos;s approval, History and access rules are always
          on. No switch here turns them off.
        </p>

        {/* Dock Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md tabular-nums">
          {shown.map((d) => {
            const unbuilt = d.tier === 'shell';
            const pct =
              d.meter_limit && d.meter_limit > 0
                ? Math.min(100, Math.round((d.meter_used / d.meter_limit) * 100))
                : 0;
            return (
              <div
                key={d.id}
                data-dock-card={d.id}
                className={cn(
                  'border border-light-outline-variant rounded-xl p-gutter-md flex flex-col gap-gutter-sm shadow-card',
                  d.enabled ? 'bg-light-surface' : 'bg-light-surface-container-low',
                )}
              >
                <DockToggleSwitch
                  id={`dock-switch-${d.id}`}
                  label={d.name}
                  description={
                    unbuilt
                      ? 'Not built yet'
                      : `${d.source === 'off' ? 'OFF' : d.source} · ${d.tier}`
                  }
                  checked={d.enabled}
                  tone={d.source === 'trial' ? 'trial' : 'active'}
                  disabled={busyDock === d.id || (unbuilt && !d.enabled)}
                  onChange={(next) => (next ? void toggleDock(d.id, true) : setAskOff(d))}
                />
                <div className="flex items-center justify-between text-light-on-surface-variant font-mono text-mono-sm">
                  <span>
                    {d.meter_limit !== null
                      ? `${d.meter_used} / ${d.meter_limit}`
                      : `${d.meter_used} / ∞`}
                  </span>
                  <span>{d.id}</span>
                </div>
                {d.meter_limit !== null && (
                  <div className="h-1.5 rounded-full bg-light-surface-container overflow-hidden">
                    <div
                      className="h-full bg-clinical-teal rounded-full"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <Dialog
        open={askOff !== null}
        title={`Switch off ${askOff?.name ?? ''}?`}
        onClose={() => setAskOff(null)}
        actions={
          <>
            <WordAction onClick={() => setAskOff(null)}>Keep it on</WordAction>
            <FilledButton
              onClick={() => {
                if (askOff) void toggleDock(askOff.id, false);
                setAskOff(null);
              }}
            >
              Switch off
            </FilledButton>
          </>
        }
      >
        <p>
          The clinic will not see this feature or the records made with it. Nothing is deleted, and
          they come back when it is switched on again.
        </p>
        {askOff && GONE_FROM_CONSULT[askOff.id] && (
          <p className="mt-2 font-semibold">{GONE_FROM_CONSULT[askOff.id]}</p>
        )}
      </Dialog>

      <div className="lg:col-span-4 sticky top-6">
        <LiveSidebarPreview items={previewItems} />
      </div>
    </section>
  );
}
