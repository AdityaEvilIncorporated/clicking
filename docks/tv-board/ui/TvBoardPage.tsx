import {
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Plus,
  QrCode,
  Shield,
  Trash2,
  Tv,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  createTvDevice,
  fetchClinicDisplaySummary,
  fetchTvDevices,
  revokeTvDevice,
  updateTvDevice,
  type ClinicDisplaySummary,
  type TvDeviceItem,
} from './api-client';

export default function TvBoardPage() {
  const [devices, setDevices] = useState<TvDeviceItem[]>([]);
  const [clinicMeta, setClinicMeta] = useState<ClinicDisplaySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [label, setLabel] = useState('Main Waiting TV');
  const [cabinLabel, setCabinLabel] = useState('Cabin 1');
  const [showPatientName, setShowPatientName] = useState(false);
  const [showQrFooter, setShowQrFooter] = useState(true);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [list, summary] = await Promise.all([
          fetchTvDevices(),
          fetchClinicDisplaySummary(),
        ]);
        if (!active) return;
        setDevices(list);
        setClinicMeta(summary);
      } catch {
        // Keep calm empty state when API is unavailable during SSR
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function onPairSubmit(e: FormEvent) {
    e.preventDefault();
    if (!label.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      const created = await createTvDevice({
        label: label.trim(),
        cabinLabel: cabinLabel.trim() || 'Cabin 1',
        ...(clinicMeta?.name ? { clinicName: clinicMeta.name } : {}),
        ...(clinicMeta?.slug !== undefined ? { clinicSlug: clinicMeta.slug } : {}),
        ...(clinicMeta?.doctorDisplay !== undefined
          ? { doctorDisplay: clinicMeta.doctorDisplay }
          : {}),
        showPatientName,
        showQrFooter,
      });
      setDevices((prev) => [created, ...prev]);
      setLabel('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to pair TV screen');
    } finally {
      setSaving(false);
    }
  }

  async function onToggle(
    device: TvDeviceItem,
    patch: Partial<{ showPatientName: boolean; showQrFooter: boolean }>,
  ) {
    if (busyId) return;
    setBusyId(device.id);
    setError(null);
    try {
      const updated = await updateTvDevice(device.id, patch);
      setDevices((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update TV setting');
    } finally {
      setBusyId(null);
    }
  }

  async function onRevoke(id: string) {
    if (busyId) return;
    setBusyId(id);
    setError(null);
    try {
      await revokeTvDevice(id);
      setDevices((prev) => prev.filter((d) => d.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke TV screen');
    } finally {
      setBusyId(null);
    }
  }

  async function copyUrl(device: TvDeviceItem) {
    const target =
      typeof window !== 'undefined'
        ? `${window.location.origin}${device.publicPath}`
        : device.publicPath;
    try {
      await navigator.clipboard.writeText(target);
      setCopiedCode(device.deviceCode);
      window.setTimeout(() => setCopiedCode(null), 1800);
    } catch {
      setCopiedCode(null);
    }
  }

  return (
    <section
      data-dock-page="tv-board"
      className="min-h-full bg-light-background text-light-on-background p-gutter-xl flex flex-col gap-gutter-xl"
    >
      <header className="flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant pb-gutter-lg">
        <div className="flex items-center gap-gutter-md">
          <div className="w-10 h-10 rounded-lg bg-light-primary-container text-light-on-primary-container flex items-center justify-center">
            <Tv className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="font-headline text-headline-md text-light-on-surface">
              Waiting Room TV
            </h1>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Pair a waiting-room screen to stream live OPD tokens without exposing phone numbers
              or clinical notes.
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-gutter-xs rounded-full bg-light-surface-container px-gutter-md py-gutter-xs font-label text-label-sm text-light-on-surface-variant">
          <Shield className="w-3.5 h-3.5 text-light-primary" aria-hidden="true" />
          Privacy-first display
        </span>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl">
        <form
          onSubmit={onPairSubmit}
          className="lg:col-span-4 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-md h-fit"
        >
          <h2 className="font-title text-title-md text-light-on-surface">Pair New TV Screen</h2>

          <label className="flex flex-col gap-gutter-xs">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Screen Label
            </span>
            <input
              type="text"
              required
              maxLength={80}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Ground Floor Waiting TV"
              className="rounded-lg border border-light-outline-variant bg-light-surface px-gutter-md py-gutter-sm font-body text-body-md text-light-on-surface focus:outline-none focus:border-light-primary"
            />
          </label>

          <label className="flex flex-col gap-gutter-xs">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Cabin Label
            </span>
            <input
              type="text"
              maxLength={60}
              value={cabinLabel}
              onChange={(e) => setCabinLabel(e.target.value)}
              placeholder="Cabin 1"
              className="rounded-lg border border-light-outline-variant bg-light-surface px-gutter-md py-gutter-sm font-body text-body-md text-light-on-surface focus:outline-none focus:border-light-primary"
            />
          </label>

          <label className="flex items-start gap-gutter-sm rounded-lg border border-light-outline-variant p-gutter-md cursor-pointer">
            <input
              type="checkbox"
              checked={showPatientName}
              onChange={(e) => setShowPatientName(e.target.checked)}
              className="mt-0.5 rounded border-light-outline text-light-primary focus:ring-light-primary"
            />
            <span className="flex flex-col">
              <span className="font-label text-label-sm text-light-on-surface">
                Show patient first name
              </span>
              <span className="font-body text-body-sm text-light-on-surface-variant">
                Off by default — shows token number only unless enabled.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-gutter-sm rounded-lg border border-light-outline-variant p-gutter-md cursor-pointer">
            <input
              type="checkbox"
              checked={showQrFooter}
              onChange={(e) => setShowQrFooter(e.target.checked)}
              className="mt-0.5 rounded border-light-outline text-light-primary focus:ring-light-primary"
            />
            <span className="flex flex-col">
              <span className="font-label text-label-sm text-light-on-surface">
                Show QR check-in footer
              </span>
              <span className="font-body text-body-sm text-light-on-surface-variant">
                Guides walk-in patients to scan the desk QR check-in link.
              </span>
            </span>
          </label>

          {error ? (
            <p className="rounded-lg bg-safety-red-bg text-on-safety-red-bg px-gutter-md py-gutter-sm font-body text-body-sm">
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={saving || !label.trim()}
            className="inline-flex items-center justify-center gap-gutter-xs rounded-lg bg-light-primary hover:bg-clinical-teal-hover text-light-on-primary px-gutter-lg py-gutter-sm font-label text-label-lg transition-colors duration-state-change disabled:opacity-50"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            {saving ? 'Pairing…' : 'Pair TV Screen'}
          </button>
        </form>

        <div className="lg:col-span-8 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-md">
          <div className="flex items-center justify-between">
            <h2 className="font-title text-title-md text-light-on-surface">
              Paired TV Screens ({devices.length})
            </h2>
            {loading ? (
              <span className="font-body text-body-sm text-light-on-surface-variant">
                Loading…
              </span>
            ) : null}
          </div>

          {devices.length === 0 && !loading ? (
            <div className="rounded-lg border border-dashed border-light-outline-variant p-section text-center text-light-on-surface-variant font-body text-body-md">
              No waiting-room TV screens paired yet. Pair a screen to generate its private TV URL.
            </div>
          ) : (
            <ul className="divide-y divide-light-outline-variant">
              {devices.map((device) => (
                <li
                  key={device.id}
                  className="py-gutter-lg flex flex-col gap-gutter-md first:pt-0 last:pb-0"
                >
                  <div className="flex flex-wrap items-start justify-between gap-gutter-md">
                    <div>
                      <div className="flex items-center gap-gutter-sm">
                        <h3 className="font-title text-title-md text-light-on-surface">
                          {device.label}
                        </h3>
                        <span className="rounded bg-light-surface-container px-gutter-sm py-0.5 font-mono text-mono-sm text-light-on-surface-variant">
                          {device.cabinLabel}
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-mono-sm text-light-on-surface-variant break-all">
                        {device.publicPath}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-gutter-sm">
                      <button
                        type="button"
                        onClick={() => void copyUrl(device)}
                        className="inline-flex items-center gap-gutter-xs rounded-lg border border-light-outline-variant px-gutter-md py-gutter-xs font-label text-label-sm text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change"
                      >
                        {copiedCode === device.deviceCode ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-safety-green" aria-hidden="true" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                            Copy URL
                          </>
                        )}
                      </button>

                      <a
                        href={device.publicPath}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-gutter-xs rounded-lg border border-light-outline-variant px-gutter-md py-gutter-xs font-label text-label-sm text-light-primary hover:bg-light-primary-container transition-colors duration-state-change"
                      >
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        Open TV View
                      </a>

                      <button
                        type="button"
                        disabled={busyId === device.id}
                        onClick={() => void onRevoke(device.id)}
                        className="inline-flex items-center gap-gutter-xs rounded-lg border border-light-outline-variant px-gutter-md py-gutter-xs font-label text-label-sm text-safety-red hover:bg-safety-red-bg transition-colors duration-state-change disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Revoke
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-gutter-md">
                    <button
                      type="button"
                      disabled={busyId === device.id}
                      onClick={() =>
                        void onToggle(device, { showPatientName: !device.showPatientName })
                      }
                      aria-pressed={device.showPatientName}
                      className="inline-flex items-center gap-gutter-xs rounded-full border border-light-outline-variant px-gutter-md py-gutter-xs font-label text-label-sm text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change"
                    >
                      {device.showPatientName ? (
                        <Eye className="w-3.5 h-3.5 text-light-primary" aria-hidden="true" />
                      ) : (
                        <EyeOff className="w-3.5 h-3.5 text-light-outline" aria-hidden="true" />
                      )}
                      {device.showPatientName ? 'First Name: Visible' : 'First Name: Hidden'}
                    </button>

                    <button
                      type="button"
                      disabled={busyId === device.id}
                      onClick={() =>
                        void onToggle(device, { showQrFooter: !device.showQrFooter })
                      }
                      aria-pressed={device.showQrFooter}
                      className="inline-flex items-center gap-gutter-xs rounded-full border border-light-outline-variant px-gutter-md py-gutter-xs font-label text-label-sm text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change"
                    >
                      <QrCode
                        className={`w-3.5 h-3.5 ${device.showQrFooter ? 'text-light-primary' : 'text-light-outline'}`}
                        aria-hidden="true"
                      />
                      {device.showQrFooter ? 'QR Footer: On' : 'QR Footer: Off'}
                    </button>

                    <span className="font-mono text-mono-sm text-light-on-surface-variant ml-auto">
                      {device.lastSeenAt ? 'Live heartbeat recorded' : 'Awaiting first display open'}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
