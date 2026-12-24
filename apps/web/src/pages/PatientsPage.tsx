import { DockProvider, DockSlot } from '@clinic-os/dock-sdk/react';
import type { Duration, RxApprover, Sex } from '@clinic-os/schemas';
import { ClinicalToast, TableSkeleton, cn } from '@clinic-os/ui';
import {
  Activity,
  Download,
  MoreHorizontal,
  Plus,
  Printer,
  RotateCcw,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ClinicChrome } from '../components/ClinicChrome';
import { devEnabledDocks } from '../dev-docks';
import { webDocks } from '../docks.gen';
import { fetchClinicBootstrap } from '../lib/auth-client';
import {
  addPatientToQueue,
  createPatient,
  deleteOrErasePatient,
  exportPatientBundle,
  fetchEnabledDocks,
  fetchPatientDetail,
  fetchPatients,
  fetchRxApprover,
  type PatientDetailDto,
  type PatientSummary,
} from '../lib/clinic-api';

export interface PatientsPageProps {
  selectedPatientId?: string | null;
  onNavigate?: (path: string) => void;
  enabledDocks?: readonly string[];
  /** Optional preloaded state for isolated SSR / unit tests. */
  initialData?: {
    clinicName?: string;
    patients: PatientSummary[];
    detail?: PatientDetailDto | null;
  };
}

function formatDateIst(iso: string | null | undefined): string {
  if (!iso) return 'No visits yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(d);
}

function formatAgeSex(age: number | null, sex: Sex | null): string {
  const parts: string[] = [];
  if (age !== null) parts.push(`${age}${sex ? sex[0]?.toUpperCase() : 'y'}`);
  else if (sex) parts.push(sex[0]?.toUpperCase() ?? '');
  return parts.join('');
}

function formatDuration(d: Duration | null): string {
  if (!d) return '';
  if (d === 'CONTINUE') return 'continue';
  return `${d.value} ${d.unit}`;
}

function extractNumericSeries(encounters: PatientDetailDto['encounters'], key: string): number[] {
  const vals: number[] = [];
  for (const e of [...encounters].reverse()) {
    const raw = e.vitals?.[key];
    const n =
      typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseFloat(raw) : NaN;
    if (Number.isFinite(n)) vals.push(n);
  }
  return vals;
}

function VitalsSparkline({
  label,
  values,
  unit,
}: {
  label: string;
  values: number[];
  unit: string;
}) {
  if (values.length === 0) return null;
  const latest = values[values.length - 1];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values
    .map((v, i) => {
      const x = values.length === 1 ? 56 : (i / (values.length - 1)) * 108 + 4;
      const y = 24 - ((v - min) / span) * 18;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <div className="border border-light-outline-variant rounded-lg p-gutter-sm bg-light-surface-container-low flex items-center justify-between gap-gutter-sm">
      <div>
        <div className="font-label text-label-sm text-light-on-surface-variant">{label}</div>
        <div className="font-mono text-label-lg text-light-on-surface tabular-nums">
          {latest} {unit}
        </div>
      </div>
      <svg viewBox="0 0 116 28" className="w-24 h-7 shrink-0" aria-hidden="true">
        <polyline
          fill="none"
          stroke="#0F766E"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={points}
        />
      </svg>
    </div>
  );
}

export function PatientsPage({
  selectedPatientId = null,
  onNavigate,
  enabledDocks,
  initialData,
}: PatientsPageProps) {
  const [clinicName, setClinicName] = useState(initialData?.clinicName ?? 'Clinic OS');
  const [patientsList, setPatientsList] = useState<PatientSummary[]>(initialData?.patients ?? []);
  const [activeId, setActiveId] = useState<string | null>(
    selectedPatientId ?? initialData?.detail?.patient.id ?? initialData?.patients[0]?.id ?? null,
  );
  const [detail, setDetail] = useState<PatientDetailDto | null>(initialData?.detail ?? null);
  const [loadingList, setLoadingList] = useState(!initialData);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [query, setQuery] = useState('');
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [activeDocks, setActiveDocks] = useState<string[]>([...(enabledDocks ?? [])]);

  // New patient modal state
  const [showNewForm, setShowNewForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newAge, setNewAge] = useState('');
  const [newSex, setNewSex] = useState<Sex | ''>('');
  const [newAllergy, setNewAllergy] = useState('');
  const [creating, setCreating] = useState(false);

  // DPDP menu + print state
  const [dpdpOpen, setDpdpOpen] = useState(false);
  const [confirmErase, setConfirmErase] = useState(false);
  const [reprintRxId, setReprintRxId] = useState<string | null>(null);
  const [reprintApprover, setReprintApprover] = useState<RxApprover | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  };

  // A reprint always carries the details of the doctor who approved it, or doesn't print.
  const handleReprint = async (rxId: string) => {
    try {
      const approver = await fetchRxApprover(rxId);
      setReprintApprover(approver);
      setReprintRxId(rxId);
      if (typeof window !== 'undefined') setTimeout(() => window.print(), 50);
    } catch (err) {
      setReprintRxId(null);
      showToast(err instanceof Error ? err.message : 'Could not reprint this prescription');
    }
  };

  useEffect(() => {
    if (selectedPatientId !== undefined) setActiveId(selectedPatientId);
  }, [selectedPatientId]);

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
    if (initialData) return;
    let cancelled = false;
    void (async () => {
      setLoadingList(true);
      setErrorMsg(null);
      try {
        const [boot, rows, docks] = await Promise.all([
          fetchClinicBootstrap().catch(() => null),
          fetchPatients(),
          enabledDocks ? Promise.resolve([...enabledDocks]) : fetchEnabledDocks(),
        ]);
        if (cancelled) return;
        if (boot?.clinic?.name) setClinicName(boot.clinic.name);
        setPatientsList(rows);
        setActiveDocks(docks.length > 0 ? docks : devEnabledDocks());
        if (!selectedPatientId && rows[0]) {
          setActiveId(rows[0].id);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load patients');
        }
      } finally {
        if (!cancelled) setLoadingList(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialData, enabledDocks, selectedPatientId]);

  useEffect(() => {
    if (initialData?.detail && activeId === initialData.detail.patient.id) return;
    if (!activeId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      setLoadingDetail(true);
      setDpdpOpen(false);
      setConfirmErase(false);
      try {
        const loaded = await fetchPatientDetail(activeId);
        if (!cancelled) setDetail(loaded);
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load patient chart');
        }
      } finally {
        if (!cancelled) setLoadingDetail(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeId, initialData]);

  const filteredPatients = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return patientsList;
    return patientsList.filter((p) =>
      `${p.full_name} ${p.phone} ${p.abha_number ?? ''}`.toLowerCase().includes(needle),
    );
  }, [patientsList, query]);

  const selectPatient = (id: string) => {
    setActiveId(id);
    if (onNavigate) onNavigate(`/patients/${id}`);
  };

  const handleCreatePatient = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setCreating(true);
    try {
      const created = await createPatient({
        full_name: newName.trim(),
        phone: newPhone.trim(),
        age_years: newAge.trim() ? Number.parseInt(newAge, 10) : null,
        sex: newSex || null,
        allergies: newAllergy.trim()
          ? [{ substance: newAllergy.trim(), reaction: null, severity: 'moderate' }]
          : [],
      });
      setPatientsList((prev) => [created, ...prev]);
      setShowNewForm(false);
      setNewName('');
      setNewPhone('');
      setNewAge('');
      setNewSex('');
      setNewAllergy('');
      selectPatient(created.id);
      showToast('Patient added to directory');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not add patient');
    } finally {
      setCreating(false);
    }
  };

  const handleAddToQueue = async (patient: PatientSummary) => {
    setErrorMsg(null);
    setBusyAction(true);
    try {
      const enc = await addPatientToQueue(patient.id);
      showToast(`Token #${enc.token_number} added to queue`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not add to queue');
    } finally {
      setBusyAction(false);
    }
  };

  const handleExport = async (patientId: string) => {
    setDpdpOpen(false);
    setBusyAction(true);
    try {
      const data = await exportPatientBundle(patientId);
      if (typeof document !== 'undefined') {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `patient-${patientId}.json`;
        a.click();
        URL.revokeObjectURL(url);
      }
      showToast('Patient record exported (DPDP)');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not export patient');
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteOrErase = async (patientId: string) => {
    setBusyAction(true);
    try {
      const mode = await deleteOrErasePatient(patientId);
      setDpdpOpen(false);
      setConfirmErase(false);
      if (mode === 'deleted') {
        setPatientsList((prev) => prev.filter((p) => p.id !== patientId));
        setActiveId(null);
        setDetail(null);
        if (onNavigate) onNavigate('/patients');
        showToast('Patient record deleted (DPDP)');
      } else {
        setPatientsList((prev) =>
          prev.map((p) =>
            p.id === patientId
              ? { ...p, full_name: 'Erased Patient', phone: '+910000000000', allergies: [] }
              : p,
          ),
        );
        const refreshed = await fetchPatientDetail(patientId);
        setDetail(refreshed);
        showToast('Patient PII erased (DPDP)');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not remove patient data');
    } finally {
      setBusyAction(false);
    }
  };

  const bpSeries = detail ? extractNumericSeries(detail.encounters, 'bp_sys') : [];
  const pulseSeries = detail ? extractNumericSeries(detail.encounters, 'pulse') : [];
  const weightSeries = detail ? extractNumericSeries(detail.encounters, 'weight_kg') : [];
  const reprintRx = detail?.prescriptions.find((rx) => rx.id === reprintRxId) ?? null;

  return (
    <ClinicChrome
      active="patients"
      clinicName={clinicName}
      offline={isOffline}
      {...(onNavigate ? { onNavigate } : {})}
      headerRight={
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search name, +91 phone, ABHA..."
          aria-label="Search patients"
          className="w-72 h-9 px-gutter-md rounded bg-light-surface-container-low border border-light-outline-variant font-body text-body-sm focus:border-light-primary focus:ring-1 focus:ring-light-primary"
        />
      }
    >
      <DockProvider docks={webDocks} enabled={activeDocks}>
        <main className="flex-1 grid grid-cols-1 lg:grid-cols-[58fr_42fr] min-h-0">
          {/* Left: Patients Directory */}
          <section className="p-gutter-xl flex flex-col gap-gutter-lg border-r border-light-outline-variant print:hidden">
            <div className="flex items-center justify-between gap-gutter-md">
              <h1 className="font-headline text-headline-md text-light-on-surface">Patients</h1>
              <button
                type="button"
                onClick={() => setShowNewForm((v) => !v)}
                className="min-h-[40px] px-gutter-md rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-clinical-teal-hover inline-flex items-center gap-1.5 transition-colors duration-state-change"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                New Patient
              </button>
            </div>

            {errorMsg ? (
              <div
                role="alert"
                className="rounded-lg border border-safety-red/30 bg-safety-red-bg px-gutter-md py-gutter-sm text-on-safety-red-bg text-body-sm"
              >
                {errorMsg}
              </div>
            ) : null}

            {showNewForm ? (
              <form
                onSubmit={handleCreatePatient}
                className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg grid grid-cols-1 sm:grid-cols-2 gap-gutter-md"
              >
                <div className="sm:col-span-2 flex items-center justify-between">
                  <span className="font-title text-title-md text-light-on-surface inline-flex items-center gap-1.5">
                    <UserPlus className="w-4 h-4 text-light-primary" aria-hidden="true" />
                    Register Patient
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowNewForm(false)}
                    className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface"
                  >
                    Cancel
                  </button>
                </div>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Full Name
                  </span>
                  <input
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g. Ramesh Verma"
                    className="h-9 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-sm"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Mobile (+91)
                  </span>
                  <input
                    required
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    placeholder="+919000011223"
                    className="h-9 px-gutter-md rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Age (yrs)
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={130}
                    value={newAge}
                    onChange={(e) => setNewAge(e.target.value)}
                    placeholder="48"
                    className="h-9 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-sm tabular-nums"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Sex
                  </span>
                  <select
                    value={newSex}
                    onChange={(e) => setNewSex(e.target.value as Sex | '')}
                    className="h-9 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-sm"
                  >
                    <option value="">Select...</option>
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                    <option value="other">Other</option>
                  </select>
                </label>
                <label className="sm:col-span-2 flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Known Allergy (optional)
                  </span>
                  <input
                    value={newAllergy}
                    onChange={(e) => setNewAllergy(e.target.value)}
                    placeholder="e.g. Penicillin"
                    className="h-9 px-gutter-md rounded border border-light-outline-variant bg-light-surface text-body-sm"
                  />
                </label>
                <div className="sm:col-span-2 flex justify-end">
                  <button
                    type="submit"
                    disabled={creating}
                    className="min-h-[38px] px-gutter-md rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-clinical-teal-hover disabled:opacity-60"
                  >
                    {creating ? 'Saving...' : 'Save Patient'}
                  </button>
                </div>
              </form>
            ) : null}

            {loadingList ? (
              <TableSkeleton
                columns={[
                  { label: 'Patient', widthClass: 'flex-1' },
                  { label: 'Phone', widthClass: 'w-32' },
                  { label: 'Allergies', widthClass: 'w-24' },
                  { label: 'Last Visit', widthClass: 'w-24' },
                  { label: 'Action', widthClass: 'w-28', align: 'right' },
                ]}
                rows={4}
              />
            ) : (
              <div className="bg-light-surface border border-light-outline-variant rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-light-outline-variant">
                      <th className="py-gutter-md px-gutter-lg font-label text-label-sm text-light-on-surface-variant">
                        Patient
                      </th>
                      <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                        Phone
                      </th>
                      <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                        Allergies
                      </th>
                      <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                        Last Visit
                      </th>
                      <th className="py-gutter-md px-gutter-lg text-right font-label text-label-sm text-light-on-surface-variant">
                        Action
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-light-outline-variant">
                    {filteredPatients.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          className="py-gutter-xl px-gutter-lg text-center text-body-sm text-light-on-surface-variant"
                        >
                          No patients match your search.
                        </td>
                      </tr>
                    ) : (
                      filteredPatients.map((p) => {
                        const selected = p.id === activeId;
                        const ageSex = formatAgeSex(p.age_years, p.sex);
                        return (
                          <tr
                            key={p.id}
                            onClick={() => selectPatient(p.id)}
                            className={cn(
                              'cursor-pointer transition-colors duration-state-change',
                              selected
                                ? 'bg-light-primary-container/30'
                                : 'hover:bg-light-surface-container-low',
                            )}
                          >
                            <td className="py-gutter-md px-gutter-lg">
                              <div className="font-label text-label-lg text-light-on-surface">
                                {p.full_name}
                                {ageSex ? ` · ${ageSex}` : ''}
                              </div>
                              {p.family_count > 1 ? (
                                <div className="font-body text-body-sm text-light-on-surface-variant">
                                  Household ({p.family_count})
                                </div>
                              ) : null}
                            </td>
                            <td className="py-gutter-md px-gutter-md font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                              {p.phone}
                            </td>
                            <td className="py-gutter-md px-gutter-md">
                              {p.allergies.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {p.allergies.map((a) => (
                                    <span
                                      key={a.substance}
                                      className="px-gutter-sm py-gutter-xs rounded-full bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm"
                                    >
                                      {a.substance}
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <span className="font-body text-body-sm text-light-on-surface-variant">
                                  —
                                </span>
                              )}
                            </td>
                            <td className="py-gutter-md px-gutter-md font-body text-body-sm text-light-on-surface-variant tabular-nums">
                              {formatDateIst(p.last_visit_at)}
                            </td>
                            <td className="py-gutter-md px-gutter-lg text-right">
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleAddToQueue(p);
                                }}
                                className={cn(
                                  'px-gutter-sm py-gutter-xs rounded border font-label text-label-sm transition-colors duration-state-change',
                                  selected
                                    ? 'border-light-primary text-light-primary hover:bg-light-primary-container'
                                    : 'border-light-outline-variant text-light-on-surface hover:bg-light-surface-container',
                                )}
                              >
                                Add to Queue
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Right: Slide-Over Longitudinal Chart */}
          <aside className="bg-light-surface p-gutter-xl flex flex-col gap-gutter-lg">
            {loadingDetail ? (
              <div className="text-body-sm text-light-on-surface-variant">
                Loading patient chart...
              </div>
            ) : !detail ? (
              <div className="flex-1 flex items-center justify-center text-center text-body-sm text-light-on-surface-variant">
                Select a patient from the directory to open their chart.
              </div>
            ) : (
              <>
                <div className="flex items-start justify-between border-b border-light-outline-variant pb-gutter-md relative">
                  <div>
                    <h2 className="font-headline text-headline-md text-light-on-surface">
                      {detail.patient.full_name}
                      {formatAgeSex(detail.patient.age_years, detail.patient.sex)
                        ? ` · ${formatAgeSex(detail.patient.age_years, detail.patient.sex)}`
                        : ''}
                    </h2>
                    <p className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                      {detail.patient.phone}
                      {detail.patient.abha_number ? ` · ABHA: ${detail.patient.abha_number}` : ''}
                    </p>
                  </div>

                  <div className="relative print:hidden">
                    <button
                      type="button"
                      aria-label="DPDP options"
                      aria-expanded={dpdpOpen}
                      onClick={() => {
                        setDpdpOpen((v) => !v);
                        setConfirmErase(false);
                      }}
                      className="w-9 h-9 rounded border border-light-outline-variant flex items-center justify-center text-light-on-surface-variant hover:bg-light-surface-container"
                    >
                      <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
                    </button>

                    {dpdpOpen ? (
                      <div
                        role="menu"
                        className="absolute right-0 mt-1 w-56 bg-light-surface border border-light-outline-variant rounded-lg shadow-lg p-1.5 z-20 flex flex-col gap-1"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void handleExport(detail.patient.id)}
                          className="w-full text-left px-gutter-sm py-gutter-sm rounded hover:bg-light-surface-container font-label text-label-sm text-light-on-surface inline-flex items-center gap-2"
                        >
                          <Download className="w-4 h-4 text-light-primary" aria-hidden="true" />
                          Export Patient (DPDP)
                        </button>
                        {!confirmErase ? (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => setConfirmErase(true)}
                            className="w-full text-left px-gutter-sm py-gutter-sm rounded hover:bg-safety-red-bg font-label text-label-sm text-safety-red inline-flex items-center gap-2"
                          >
                            <Trash2 className="w-4 h-4" aria-hidden="true" />
                            Delete / Erase Patient
                          </button>
                        ) : (
                          <button
                            type="button"
                            role="menuitem"
                            disabled={busyAction}
                            onClick={() => void handleDeleteOrErase(detail.patient.id)}
                            className="w-full text-left px-gutter-sm py-gutter-sm rounded bg-safety-red text-on-safety-red font-label text-label-sm inline-flex items-center gap-2"
                          >
                            <Trash2 className="w-4 h-4" aria-hidden="true" />
                            Confirm DPDP Erasure
                          </button>
                        )}
                      </div>
                    ) : null}
                  </div>
                </div>

                {/* Allergies & Family Chips */}
                <div className="flex flex-wrap items-center gap-gutter-sm">
                  {detail.patient.allergies.map((a) => (
                    <span
                      key={a.substance}
                      className="px-gutter-sm py-gutter-xs rounded-full bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm"
                    >
                      {`Allergy: ${a.substance}`}
                    </span>
                  ))}
                  {detail.familyMembers.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => selectPatient(f.id)}
                      className="px-gutter-sm py-gutter-xs rounded-full bg-light-surface-container text-light-on-surface-variant font-label text-label-sm hover:bg-light-surface-container-high"
                    >
                      {f.full_name}
                    </button>
                  ))}
                </div>

                {/* Vitals Sparklines */}
                {bpSeries.length > 0 || pulseSeries.length > 0 || weightSeries.length > 0 ? (
                  <div className="flex flex-col gap-gutter-sm">
                    <h3 className="font-label text-label-sm text-light-on-surface-variant inline-flex items-center gap-1.5">
                      <Activity className="w-3.5 h-3.5" aria-hidden="true" />
                      Vitals Trend
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm">
                      <VitalsSparkline label="Systolic BP" values={bpSeries} unit="mmHg" />
                      <VitalsSparkline label="Pulse" values={pulseSeries} unit="bpm" />
                      <VitalsSparkline label="Weight" values={weightSeries} unit="kg" />
                    </div>
                  </div>
                ) : null}

                {/* Quiet Vertical Timeline of Approved Prescriptions */}
                <div className="flex flex-col gap-gutter-md">
                  <h3 className="font-label text-label-sm text-light-on-surface-variant">
                    Visit Timeline
                  </h3>

                  {detail.prescriptions.length === 0 ? (
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      No approved prescriptions recorded yet.
                    </p>
                  ) : (
                    detail.prescriptions.map((rx) => {
                      const diag =
                        rx.structured_rx.diagnosis?.[0]?.text ??
                        rx.structured_rx.chief_complaints?.[0]?.text ??
                        'OPD Consultation';
                      const medsSummary = rx.structured_rx.medications
                        .map((m) => {
                          const name = m.brand ?? m.generic_salt ?? 'Medicine';
                          const bits = [m.frequency, formatDuration(m.duration)]
                            .filter(Boolean)
                            .join(' · ');
                          return bits ? `${name} (${bits})` : name;
                        })
                        .join(' · ');

                      return (
                        <article
                          key={rx.id}
                          className="border border-light-outline-variant rounded-lg p-gutter-md flex flex-col gap-gutter-sm"
                        >
                          <div className="flex items-center justify-between gap-gutter-sm">
                            <span className="font-label text-label-lg text-light-on-surface">
                              {diag}
                            </span>
                            <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                              {formatDateIst(rx.approved_at ?? rx.created_at)}
                            </span>
                          </div>
                          <p className="font-body text-body-sm text-light-on-surface-variant">
                            {medsSummary || 'Advice only'}
                          </p>
                          <div className="flex items-center gap-gutter-md pt-gutter-xs print:hidden">
                            <button
                              type="button"
                              onClick={() => {
                                if (onNavigate) onNavigate(`/consult?repeatRx=${rx.id}`);
                                showToast('Prescription queued for repeat');
                              }}
                              className="font-label text-label-sm text-light-primary hover:underline inline-flex items-center gap-1"
                            >
                              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                              Repeat Rx
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleReprint(rx.id)}
                              className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface inline-flex items-center gap-1"
                            >
                              <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                              Reprint
                            </button>
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>

                {/* Dock-contributed patient profile tabs (rendered via DockSlot only) */}
                <DockSlot
                  key={detail.patient.id}
                  name="patient.profile.tab"
                  props={{ patientId: detail.patient.id }}
                />

                {reprintRx && reprintApprover ? (
                  <div className="hidden print:block border-t border-light-outline-variant pt-gutter-md">
                    <h4 className="font-title text-title-md">Prescription Reprint</h4>
                    <p className="text-body-sm">
                      {detail.patient.full_name} · {detail.patient.phone}
                    </p>
                    <ul className="mt-2 list-disc pl-5 text-body-sm">
                      {reprintRx.structured_rx.medications.map((m, idx) => (
                        <li key={idx}>
                          {m.brand ?? m.generic_salt} — {m.dose} · {m.frequency} ·{' '}
                          {formatDuration(m.duration)}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-body-sm" data-testid="reprint-approver">
                      {reprintApprover.name}, {reprintApprover.qualifications.join(', ')} ·{' '}
                      {reprintApprover.council} · Reg. No. {reprintApprover.registration_number}
                    </p>
                  </div>
                ) : null}
              </>
            )}
          </aside>
        </main>
      </DockProvider>

      <div className="print:hidden">
        <ClinicalToast
          visible={toastMsg !== null}
          message={toastMsg ?? ''}
          onDismiss={() => setToastMsg(null)}
        />
      </div>
    </ClinicChrome>
  );
}
