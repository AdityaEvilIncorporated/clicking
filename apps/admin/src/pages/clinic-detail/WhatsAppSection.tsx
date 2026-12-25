import { useCallback, useState, type FormEvent } from 'react';
import { Field, OnOff, SkeletonRows, WordAction } from '@clinic-os/ui';
import { Problem, Saved } from '../../components/bits';
import {
  getAdminIntegrations,
  getClinicWhatsApp,
  getWhatsAppSetup,
  saveClinicWhatsApp,
  type AdminClinicWhatsApp,
} from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';
import { MAX_LIMIT, monthlyCostWords, readiness } from './whatsapp-words';

const TITLE = 'Automatic WhatsApp messages';

export function WhatsAppSection({
  clinicId,
  canChange,
  onOpenConnections,
}: {
  clinicId: string;
  /** Only a Super Admin may see or change this; the server refuses everyone else. */
  canChange: boolean;
  onOpenConnections: () => void;
}) {
  return (
    <section aria-label={TITLE} className="flex flex-col gap-2 bg-soma-wash p-4">
      {canChange ? (
        <Switch clinicId={clinicId} onOpenConnections={onOpenConnections} />
      ) : (
        <p>
          <strong className="font-semibold">{TITLE}.</strong> Only a Super Admin can see and change
          this.
        </p>
      )}
    </section>
  );
}

function Switch({
  clinicId,
  onOpenConnections,
}: {
  clinicId: string;
  onOpenConnections: () => void;
}) {
  const setting = useLoad(useCallback(() => getClinicWhatsApp(clinicId), [clinicId]));
  const connection = useLoad(useCallback(() => getAdminIntegrations(), []));
  const setup = useLoad(useCallback(() => getWhatsAppSetup(), []));
  const [saved, setSaved] = useState<AdminClinicWhatsApp | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const current = saved ?? setting.data?.whatsapp;
  if (!current) {
    return setting.failed ? (
      <Problem text="Could not load the WhatsApp setting." onRetry={() => void setting.reload()} />
    ) : (
      <SkeletonRows label="Loading the WhatsApp setting" rows={2} />
    );
  }

  const loaded = connection.data && (setup.data || setup.failed) ? connection.data : null;
  const ready = loaded ? readiness(loaded, setup.data) : null;
  const text = typed ?? String(current.monthly_limit);
  const limit = /^\d+$/.test(text) && Number(text) <= MAX_LIMIT ? Number(text) : null;

  async function save(next: AdminClinicWhatsApp, message: string) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await saveClinicWhatsApp(clinicId, next);
      setSaved(res.whatsapp);
      setDone(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  function saveLimit(e: FormEvent) {
    e.preventDefault();
    if (!current || limit === null) return;
    void save({ enabled: current.enabled, monthly_limit: limit }, 'Limit saved.');
  }

  return (
    <>
      <OnOff
        label={TITLE}
        checked={current.enabled}
        // It can always be switched off. Switching on waits for something to send through.
        disabled={busy || (!current.enabled && ready?.connected === false)}
        onChange={(enabled) =>
          void save(
            { enabled, monthly_limit: current.monthly_limit },
            `Automatic messages switched ${enabled ? 'on' : 'off'}.`,
          )
        }
      />
      {ready?.lines.map((line) => (
        <p key={line} className="font-semibold text-soma-amber">
          {line}
        </p>
      ))}
      {ready && !ready.connected && (
        <div>
          <WordAction onClick={onOpenConnections}>Open Connections</WordAction>
        </div>
      )}
      {connection.failed && (
        <Problem
          text="Could not check the WhatsApp connection."
          onRetry={() => void connection.reload()}
        />
      )}
      <form onSubmit={saveLimit} className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <Field
          label="Most messages in a month"
          inputMode="numeric"
          value={text}
          onChange={(e) => setTyped(e.target.value.trim())}
          {...(limit === null ? { error: 'Type a number from 0 to 20,000' } : {})}
        />
        <WordAction type="submit" disabled={busy || limit === null}>
          Save limit
        </WordAction>
      </form>
      <p className="tabular-nums">{monthlyCostWords(limit ?? current.monthly_limit)}</p>
      <p className="text-soma-sm text-soma-muted">
        A change takes up to 5 minutes.{' '}
        {!setup.data?.real_data && 'Only test numbers get a message for now. '}
        Sending by hand always works.
      </p>
      <Saved text={done} onClose={() => setDone(null)} />
      <Problem text={error} />
    </>
  );
}
