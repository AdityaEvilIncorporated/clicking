import {
  Dialog,
  Field,
  FilledButton,
  MessageLine,
  OfflineMessage,
  OnOff,
  SelectField,
  SkeletonRows,
  WordAction,
} from '@clinic-os/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { NAMES_ON_SCREEN_WARNING } from '../manifest';
import {
  createTvDevice,
  fetchClinicDisplaySummary,
  fetchTvDevices,
  revokeTvDevice,
  updateTvDevice,
  type ClinicDisplaySummary,
  type TvDeviceItem,
  type TvDoctorOption,
} from './api-client';

export default function TvBoardPage() {
  const [devices, setDevices] = useState<TvDeviceItem[]>([]);
  const [doctors, setDoctors] = useState<TvDoctorOption[]>([]);
  const [clinicMeta, setClinicMeta] = useState<ClinicDisplaySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [offline, setOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );

  const [label, setLabel] = useState('Main Waiting TV');
  const [cabinLabel, setCabinLabel] = useState('Cabin 1');
  const [doctorId, setDoctorId] = useState('');
  const [showPatientName, setShowPatientName] = useState(false);
  const [showQrFooter, setShowQrFooter] = useState(true);
  /** What to do once staff have read the privacy warning. */
  const [namesWarning, setNamesWarning] = useState<{ accept: () => void } | null>(null);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadFailed(false);
    void (async () => {
      try {
        const [list, summary] = await Promise.all([fetchTvDevices(), fetchClinicDisplaySummary()]);
        if (!active) return;
        setDevices(list.devices);
        setDoctors(list.doctors);
        if (list.newScreen) {
          setCabinLabel(list.newScreen.cabinLabel);
          setShowPatientName(list.newScreen.showPatientName);
          setShowQrFooter(list.newScreen.showQrFooter);
        }
        setClinicMeta(summary);
      } catch {
        if (active) setLoadFailed(true);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [attempt]);

  async function onPairSubmit(e: FormEvent) {
    e.preventDefault();
    if (!label.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      const selectedDoc = doctorId ? doctors.find((d) => d.id === doctorId) : undefined;
      const created = await createTvDevice({
        label: label.trim(),
        cabinLabel: cabinLabel.trim() || 'Cabin 1',
        ...(clinicMeta?.name ? { clinicName: clinicMeta.name } : {}),
        ...(clinicMeta?.slug !== undefined ? { clinicSlug: clinicMeta.slug } : {}),
        ...(selectedDoc
          ? { doctorId: selectedDoc.id, doctorDisplay: selectedDoc.name }
          : clinicMeta?.doctorDisplay !== undefined
            ? { doctorDisplay: clinicMeta.doctorDisplay }
            : {}),
        showPatientName,
        showQrFooter,
      });
      setDevices((prev) => [created, ...prev]);
      setLabel('');
      setDoctorId('');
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
    if (!device.publicUrl) return;
    try {
      await navigator.clipboard.writeText(device.publicUrl);
      setCopiedCode(device.deviceCode);
      window.setTimeout(() => setCopiedCode(null), 1800);
    } catch {
      setCopiedCode(null);
    }
  }

  return (
    <section data-dock-page="tv-board" className="font-soma text-soma-md text-soma-ink">
      <OfflineMessage offline={offline} />
      <div className="flex flex-col gap-6 p-6">
        <div>
          <h1 className="font-soma-head text-[28px] font-bold leading-tight">Waiting Room TV</h1>
          <p className="text-soma-muted">
            Show token numbers on a waiting-room screen. Phone numbers and clinical notes are never
            shown.
          </p>
        </div>
        {error && <MessageLine tone="danger" lead={error} />}

        <div className="flex flex-wrap items-start gap-8">
          <form
            onSubmit={onPairSubmit}
            className="flex min-w-0 flex-[1_1_280px] flex-col gap-3 bg-soma-wash p-5 md:max-w-sm"
          >
            <h2 className="text-soma-h2 font-semibold">Pair New TV Screen</h2>
            <Field
              label="Screen name"
              required
              maxLength={80}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
            <Field
              label="Cabin name"
              maxLength={60}
              value={cabinLabel}
              onChange={(e) => setCabinLabel(e.target.value)}
            />
            {doctors.length > 0 && (
              <SelectField
                label="Doctor"
                value={doctorId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setDoctorId(nextId);
                  const doc = doctors.find((d) => d.id === nextId);
                  if (doc?.cabin) setCabinLabel(doc.cabin);
                }}
              >
                <option value="">All doctors</option>
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.cabin ? `${d.name} (${d.cabin})` : d.name}
                  </option>
                ))}
              </SelectField>
            )}
            <OnOff
              label="Show patient first name"
              checked={showPatientName}
              onChange={(next) =>
                next
                  ? setNamesWarning({ accept: () => setShowPatientName(true) })
                  : setShowPatientName(false)
              }
            />
            <OnOff
              label="Show QR check-in footer"
              checked={showQrFooter}
              onChange={setShowQrFooter}
            />
            <FilledButton type="submit" disabled={!label.trim()} busy={saving} busyLabel="Pairing">
              Pair TV screen
            </FilledButton>
          </form>

          <div className="min-w-0 flex-[999_1_360px]">
            <h2 className="text-soma-h2 font-semibold">Paired screens</h2>
            {loading ? (
              <SkeletonRows rows={2} label="Loading paired screens" />
            ) : loadFailed ? (
              <div>
                <MessageLine tone="danger" lead="Could not load the paired screens." />
                <WordAction onClick={() => setAttempt((n) => n + 1)}>Try again</WordAction>
              </div>
            ) : devices.length === 0 ? (
              <p className="py-3 text-soma-muted">
                No screens yet. Pair one to get its private address.
              </p>
            ) : (
              <ul>
                {devices.map((device) => (
                  <li key={device.id} className="border-b border-soma-row py-3">
                    <h3 className="font-semibold">
                      {device.label}{' '}
                      <span className="font-normal text-soma-muted">{device.cabinLabel}</span>
                    </h3>
                    {device.doctorId && device.doctorDisplay ? (
                      <p className="text-soma-sm text-soma-muted">
                        {`Showing: ${device.doctorDisplay}`}
                      </p>
                    ) : null}
                    {device.publicUrl ? (
                      <p className="break-all text-soma-sm">{device.publicUrl}</p>
                    ) : (
                      <p className="text-soma-sm text-soma-amber">
                        The address for the TV is not set up yet. Please tell Soma support.
                      </p>
                    )}
                    <p className="text-soma-sm text-soma-muted">
                      {device.lastSeenAt ? 'Has been opened.' : 'Not opened yet.'}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-6">
                      {device.publicUrl && (
                        <>
                          <WordAction onClick={() => void copyUrl(device)}>
                            {copiedCode === device.deviceCode ? 'Copied' : 'Copy address'}
                          </WordAction>
                          <a
                            href={device.publicUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex min-h-[44px] items-center font-semibold text-soma-pen underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-soma-pen md:min-h-[40px]"
                          >
                            Open TV view
                          </a>
                        </>
                      )}
                      <WordAction
                        disabled={busyId === device.id}
                        aria-label={`Remove ${device.label}`}
                        onClick={() => void onRevoke(device.id)}
                      >
                        Remove
                      </WordAction>
                    </div>
                    <div className="flex max-w-sm flex-col">
                      <OnOff
                        label="First name on screen"
                        checked={device.showPatientName}
                        disabled={busyId === device.id}
                        onChange={(next) =>
                          next
                            ? setNamesWarning({
                                accept: () => void onToggle(device, { showPatientName: true }),
                              })
                            : void onToggle(device, { showPatientName: false })
                        }
                      />
                      <OnOff
                        label="QR footer"
                        checked={device.showQrFooter}
                        disabled={busyId === device.id}
                        onChange={(next) => void onToggle(device, { showQrFooter: next })}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
      <Dialog
        open={namesWarning !== null}
        title={NAMES_ON_SCREEN_WARNING.title}
        onClose={() => setNamesWarning(null)}
        actions={
          <>
            <WordAction
              onClick={() => {
                namesWarning?.accept();
                setNamesWarning(null);
              }}
            >
              {NAMES_ON_SCREEN_WARNING.accept}
            </WordAction>
            <FilledButton onClick={() => setNamesWarning(null)}>Keep names hidden</FilledButton>
          </>
        }
      >
        <p>{NAMES_ON_SCREEN_WARNING.text}</p>
      </Dialog>
    </section>
  );
}
