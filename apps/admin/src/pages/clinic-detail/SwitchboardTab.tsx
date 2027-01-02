import { Dialog, FilledButton, OnOff, WordAction } from '@clinic-os/ui';
import { MULTIPLE_CLINICS, MULTIPLE_DOCTORS } from '@clinic-os/schemas';
import { useState } from 'react';
import { Heading } from '../../components/bits';
import { FEE_TALLY_LACKS } from '../../lib/billing-words';
import type { AdminClinicDetail, AdminEvalRun } from '../../lib/admin-api';

const SIDEBAR_LABELS: Record<string, string> = {
  'ambient-scribe': 'Consult (Scribe)',
  'reception-queue': 'Front desk',
  'templates-formulary': 'Templates',
  'fee-tally': 'Billing',
  billing: 'Billing',
  appointments: 'Appointments',
  'mini-pharmacy': 'Mini pharmacy',
  'lab-lite': 'Lab',
  analytics: 'Overview',
  'hello-dock': 'Hello dock',
};

const SOURCE_WORDS: Record<string, string> = {
  plan: 'From the deal',
  override: 'Set here',
  trial: 'On trial',
  off: 'Not in the deal',
};

/** What the doctor stops seeing inside the consultation, said before the switch goes off. */
const GONE_FROM_CONSULT: Record<string, string> = {
  'vitals-panel': 'The doctor will not see vitals in the consultation.',
  'lab-lite': 'The doctor will not see lab orders or results in the consultation.',
};

/** Records that stay readable while the feature is off (T-123). All others are hidden. */
const STAYS_READABLE: Record<string, string> = {
  'vitals-panel': 'Past vitals',
  'lab-lite': 'Past lab results',
  billing: 'Past bills',
};

/** A run with passing scores that still does not open this switch. */
function whyNotCounted(run: AdminEvalRun): string {
  if (run.dataset !== 'owner_clips') {
    return 'The latest test scored well, but not on this clinic’s recordings, so it does not count.';
  }
  if (run.ai_mode !== 'vertex_mumbai') {
    return 'The latest test scored well, but not on the AI service in India that this switch uses.';
  }
  return 'The latest test scored well, but its record is incomplete, so it does not count.';
}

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

  const menu = [
    ...detail.docks
      .filter((d) => d.enabled && d.id !== MULTIPLE_CLINICS && d.id !== MULTIPLE_DOCTORS)
      .map((d) => ({ id: d.id, label: SIDEBAR_LABELS[d.id] ?? d.name })),
    { id: 'patients', label: 'Patients' },
    { id: 'settings', label: 'Settings' },
  ];

  return (
    <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <section aria-label="Voice prescription" className="bg-soma-band px-4 py-3">
          <OnOff
            label="Ambient Scribe Live"
            checked={detail.scribe.live}
            disabled={busyScribe || !canTurnOnScribe}
            onChange={(next) => void toggleScribeLive(next)}
          />
          <p>
            <strong className="font-semibold">
              {gatePassed ? 'Voice test passed.' : 'Voice test not passed.'}
            </strong>{' '}
            {gatePassed
              ? latestEval?.test_only
                ? 'Test data only. It passed with made-up speech, so no real patient may be recorded.'
                : 'No made-up doses and at least 92% on medicine names, on this clinic’s recordings.'
              : latestEval && latestEval.f1 >= 0.92 && latestEval.hallucinated_rows === 0
                ? whyNotCounted(latestEval)
                : 'It stays off until a test on this clinic’s recordings passes.'}
          </p>
          <p className="text-soma-sm text-soma-muted">
            {latestEval
              ? `Latest: ${latestEval.dataset}, ${latestEval.provider} (${latestEval.ai_mode}), medicine score ${(latestEval.f1 * 100).toFixed(1)}%, ${latestEval.hallucinated_rows} made-up doses`
              : 'No test recorded for this clinic yet.'}
          </p>
        </section>

        <p className="text-soma-sm text-soma-muted">
          Consent, the doctor&apos;s approval, History and access rules are always on. The
          prescription checks have their own switches, under Requests and safety.
        </p>

        <div className="grid gap-x-8 md:grid-cols-2 tabular-nums">
          {shown.map((d) => (
            <div key={d.id} data-dock-card={d.id} className="border-b border-soma-row py-1">
              <OnOff
                label={d.name}
                checked={d.enabled}
                disabled={busyDock === d.id || (d.tier === 'shell' && !d.enabled)}
                onChange={(next) => (next ? void toggleDock(d.id, true) : setAskOff(d))}
              />
              <p className="text-soma-sm text-soma-muted">
                {d.tier === 'shell' ? 'Not built yet' : (SOURCE_WORDS[d.source] ?? d.source)}
                {d.meter_limit !== null
                  ? `, ${d.meter_used} of ${d.meter_limit} used this month`
                  : d.meter_used > 0 && `, ${d.meter_used} used this month`}
              </p>
              {d.id === 'fee-tally' && d.enabled && (
                <p className="text-soma-sm text-soma-muted">{FEE_TALLY_LACKS}</p>
              )}
            </div>
          ))}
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
          {askOff?.id === MULTIPLE_CLINICS
            ? 'The owner cannot add another clinic. The clinics they already have keep working, and they can still switch between them. If they own several clinics, switch it off for each one.'
            : askOff?.id === MULTIPLE_DOCTORS
              ? 'The clinic cannot add another doctor. Doctors who are there keep working, and an invitation that was already sent can still be accepted.'
              : askOff && STAYS_READABLE[askOff.id]
                ? `The clinic cannot use this feature until it is switched on again. ${STAYS_READABLE[askOff.id]} can still be read in each patient’s record, under Past records. Nothing is deleted.`
                : 'The clinic will not see this feature or the records made with it. Nothing is deleted, and they come back when it is switched on again.'}
        </p>
        {askOff && GONE_FROM_CONSULT[askOff.id] && (
          <p className="mt-2 font-semibold">{GONE_FROM_CONSULT[askOff.id]}</p>
        )}
      </Dialog>

      <section aria-label="Clinic menu" className="bg-soma-side p-4 lg:w-48 lg:shrink-0">
        <Heading>Clinic menu</Heading>
        <ul>
          {menu.map((item) => (
            <li key={item.id} data-dock-item={item.id} className="py-1">
              {item.label}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
