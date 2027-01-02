import { DockProvider, DockSlot, hasPastRecords, PastRecords } from '@clinic-os/dock-sdk/react';
import type { Duration, RxApprover, Sex, Vitals } from '@clinic-os/schemas';
import {
  Area,
  Dialog,
  FilledButton,
  Field,
  MessageLine,
  OfflineMessage,
  PAGE_ROWS,
  SelectField,
  Skeleton,
  SkeletonRows,
  Tabs,
  WordAction,
  cn,
  useShowMore,
  whatsAppTab,
  whatsAppUrl,
} from '@clinic-os/ui';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { PatientConsents } from '../components/PatientConsents';
import { devEnabledDocks } from '../dev-docks';
import { webDocks } from '../docks.gen';
import {
  addPatientAllergy,
  addPatientToQueue,
  createPatient,
  createRxLink,
  deleteOrErasePatient,
  exportPatientBundle,
  fetchEnabledDocks,
  fetchPatientDetail,
  fetchPatientPage,
  fetchPatients,
  fetchRxApprover,
  updatePatientDetails,
  type PatientDetailDto,
  type PatientEncounterItem,
  type PatientPrescriptionItem,
  type PatientSummary,
} from '../lib/clinic-api';
import { formatNotWritten } from '../lib/rx-pdf/format';
import { openPastRxPdf } from '../lib/rx-pdf/open-past-rx';

export interface PatientsPageProps {
  selectedPatientId?: string | null;
  onNavigate?: (path: string) => void;
  enabledDocks?: readonly string[];
  /** The app's current list, so a switch changes an open screen. */
  liveDocks?: readonly string[] | null;
  /** Optional preloaded state for isolated SSR / unit tests. */
  initialData?: {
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
  if (age !== null) parts.push(`${age}`);
  if (sex) parts.push(sex[0]?.toUpperCase() ?? '');
  else if (age !== null) parts.push('y');
  return parts.join(' ');
}

function patientTitle(p: { full_name: string; age_years: number | null; sex: Sex | null }): string {
  const about = formatAgeSex(p.age_years, p.sex);
  return about ? `${p.full_name}, ${about}` : p.full_name;
}

/** `fetchPatients` with text returns at most this many, best match first. */
const SEARCH_LIMIT = 50;

function formatDuration(d: Duration | null): string {
  if (!d) return '';
  if (d === 'CONTINUE') return 'continue';
  return `${d.value} ${d.unit}`;
}

function formatVitalsBrief(v: Vitals): string {
  const bits: string[] = [];
  if (v.bp_systolic && v.bp_diastolic) bits.push(`BP ${v.bp_systolic}/${v.bp_diastolic}`);
  else if (v.bp_systolic) bits.push(`BP ${v.bp_systolic}`);
  if (v.pulse_bpm) bits.push(`PR ${v.pulse_bpm}`);
  if (v.temperature_f) bits.push(`Temp ${v.temperature_f}°F`);
  if (v.spo2_pct) bits.push(`SpO2 ${v.spo2_pct}%`);
  if (v.weight_kg) bits.push(`${v.weight_kg} kg`);
  return bits.join(' · ');
}

function vitalSeries(encounters: PatientDetailDto['encounters'], key: keyof Vitals): number[] {
  return [...encounters].reverse().flatMap((e) => e.vitals[key] ?? []);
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
    <div className="flex items-center justify-between gap-4 border-b border-soma-row py-2">
      <div>
        <div className="text-soma-sm text-soma-muted">{label}</div>
        <div className="font-semibold tabular-nums">
          {latest} {unit}
        </div>
      </div>
      <svg viewBox="0 0 116 28" className="h-7 w-28 shrink-0 text-soma-pen" aria-hidden="true">
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={points}
        />
      </svg>
    </div>
  );
}

const HEAD = 'bg-soma-wash px-3 py-2 text-left text-soma-sm font-normal text-soma-muted';
const CELL = 'border-b border-soma-row px-3 py-2 align-middle text-left font-normal';
/** On a phone these columns move under the name, so the table never needs sideways swiping. */
const WIDE_ONLY = 'hidden md:table-cell';

interface PatientTableProps {
  rows: readonly PatientSummary[];
  activeId: string | null;
  busy: boolean;
  /** The server has older patients than the ones loaded. */
  hasOlder: boolean;
  onOlder: () => Promise<boolean>;
  onSelect: (id: string) => void;
  /** Absent for someone who doesn't give tokens. */
  onQueue?: ((patient: PatientSummary) => void) | undefined;
}

function PatientTable({
  rows,
  activeId,
  busy,
  hasOlder,
  onOlder,
  onSelect,
  onQueue,
}: PatientTableProps) {
  const { shown, hasMore, showMore } = useShowMore(rows);
  const [loading, setLoading] = useState(false);
  const more = async () => {
    if (hasMore) return showMore();
    setLoading(true);
    if (await onOlder()) showMore();
    setLoading(false);
  };
  return (
    <>
      <table className="w-full border-separate border-spacing-0 tabular-nums">
        <caption className="sr-only">Patients</caption>
        <thead>
          <tr>
            <th scope="col" className={HEAD}>
              Patient
            </th>
            <th scope="col" className={cn(HEAD, WIDE_ONLY)}>
              Phone
            </th>
            <th scope="col" className={HEAD}>
              Allergies
            </th>
            <th scope="col" className={cn(HEAD, WIDE_ONLY)}>
              Last visit
            </th>
            <th scope="col" className={HEAD}>
              <span className="sr-only">Action</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((p) => (
            <tr
              key={p.id}
              onClick={() => onSelect(p.id)}
              className={cn('cursor-pointer', p.id === activeId && 'bg-soma-band')}
            >
              <th scope="row" className={CELL}>
                <button
                  type="button"
                  aria-current={p.id === activeId ? 'true' : undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(p.id);
                  }}
                  className="min-h-[44px] text-left text-soma-lg font-semibold underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-soma-pen md:min-h-0"
                >
                  {patientTitle(p)}
                </button>
                {p.patient_code ? (
                  <span className="block text-soma-sm text-soma-muted tabular-nums">
                    {p.patient_code}
                  </span>
                ) : null}
                <span className="block text-soma-sm text-soma-muted md:hidden">
                  {p.phone}
                  <br />
                  {formatDateIst(p.last_visit_at)}
                </span>
                {p.family_count > 1 ? (
                  <span className="block text-soma-sm text-soma-muted">
                    Family of {p.family_count}
                  </span>
                ) : null}
              </th>
              <td className={cn(CELL, WIDE_ONLY)}>{p.phone}</td>
              <td className={CELL}>
                {p.allergies.length > 0 ? (
                  <strong className="font-semibold text-soma-red">
                    {p.allergies.map((a) => a.substance).join(', ')}
                  </strong>
                ) : (
                  'None recorded'
                )}
              </td>
              <td className={cn(CELL, WIDE_ONLY)}>{formatDateIst(p.last_visit_at)}</td>
              <td className={cn(CELL, 'text-right')}>
                {onQueue && (
                  <WordAction
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      onQueue(p);
                    }}
                  >
                    Add to queue
                  </WordAction>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {(hasMore || hasOlder) && (
        <WordAction busy={loading} busyLabel="Loading" onClick={() => void more()}>
          Show {PAGE_ROWS} more
        </WordAction>
      )}
    </>
  );
}

interface UnifiedVisit {
  key: string;
  dateIso: string;
  encounter: PatientEncounterItem | null;
  prescription: PatientPrescriptionItem | null;
  doctorKey: string;
  doctorLabel: string | null;
  searchText: string;
}

function buildVisits(
  encounters: readonly PatientEncounterItem[],
  prescriptions: readonly PatientPrescriptionItem[],
): UnifiedVisit[] {
  const rxByEnc = new Map<string, PatientPrescriptionItem[]>();
  for (const rx of prescriptions) {
    const list = rxByEnc.get(rx.encounter_id) ?? [];
    list.push(rx);
    rxByEnc.set(rx.encounter_id, list);
  }
  const encById = new Map(encounters.map((e) => [e.id, e]));
  const items: UnifiedVisit[] = [];
  const usedRx = new Set<string>();

  for (const enc of encounters) {
    const rxs = rxByEnc.get(enc.id) ?? [];
    const docName = enc.doctor_name ?? rxs[0]?.approved_by_name ?? null;
    const docLabel = docName
      ? enc.doctor_cabin
        ? `${docName} (${enc.doctor_cabin})`
        : docName
      : null;
    const doctorKey = enc.doctor_id ?? rxs[0]?.approved_by ?? (docName ? `name:${docName}` : '');

    if (rxs.length === 0) {
      const vitalsText = formatVitalsBrief(enc.vitals);
      items.push({
        key: `enc:${enc.id}`,
        dateIso: enc.created_at,
        encounter: enc,
        prescription: null,
        doctorKey,
        doctorLabel: docLabel,
        searchText: [docLabel, enc.status, vitalsText, `token ${enc.token_number}`]
          .filter(Boolean)
          .join(' ')
          .toLowerCase(),
      });
    } else {
      for (const rx of rxs) {
        usedRx.add(rx.id);
        const rxDoc = rx.approved_by_name ?? docName;
        const rxDocLabel = rxDoc
          ? enc.doctor_cabin
            ? `${rxDoc} (${enc.doctor_cabin})`
            : rxDoc
          : null;
        const srx = rx.structured_rx;
        const searchText = [
          rxDocLabel,
          formatVitalsBrief(enc.vitals),
          ...srx.chief_complaints.map((c) => c.text),
          ...srx.diagnosis.map((d) => d.text),
          ...srx.medications.flatMap((m) => [m.brand, m.generic_salt, m.instructions]),
          ...srx.investigations.map((i) => i.name),
          ...srx.advice.map((a) => a.text),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        items.push({
          key: `rx:${rx.id}`,
          dateIso: rx.approved_at ?? enc.created_at,
          encounter: enc,
          prescription: rx,
          doctorKey: rx.approved_by ?? doctorKey,
          doctorLabel: rxDocLabel,
          searchText,
        });
      }
    }
  }

  for (const rx of prescriptions) {
    if (usedRx.has(rx.id)) continue;
    const enc = encById.get(rx.encounter_id) ?? null;
    const srx = rx.structured_rx;
    items.push({
      key: `rx:${rx.id}`,
      dateIso: rx.approved_at ?? rx.created_at,
      encounter: enc,
      prescription: rx,
      doctorKey: rx.approved_by ?? '',
      doctorLabel: rx.approved_by_name ?? null,
      searchText: [
        rx.approved_by_name,
        ...srx.chief_complaints.map((c) => c.text),
        ...srx.diagnosis.map((d) => d.text),
        ...srx.medications.flatMap((m) => [m.brand, m.generic_salt]),
        ...srx.investigations.map((i) => i.name),
        ...srx.advice.map((a) => a.text),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase(),
    });
  }

  return items.sort((a, b) => Date.parse(b.dateIso) - Date.parse(a.dateIso));
}

function VisitList({
  visits,
  onRepeat,
  onReprint,
  onOpenPdf,
  onWhatsApp,
  openingPdfId = null,
  sendingId = null,
}: {
  visits: readonly UnifiedVisit[];
  onRepeat: (rxId: string) => void;
  onReprint: (rxId: string) => void;
  onOpenPdf: (rx: PatientDetailDto['prescriptions'][number]) => void;
  onWhatsApp: (rxId: string) => void;
  openingPdfId?: string | null;
  sendingId?: string | null;
}) {
  const { shown, hasMore, showMore } = useShowMore(visits);
  return (
    <div className="flex flex-col gap-3">
      {shown.map((v) => {
        const rx = v.prescription;
        const enc = v.encounter;
        const vitalsText = enc ? formatVitalsBrief(enc.vitals) : '';
        if (!rx) {
          return (
            <article key={v.key} className="border-b border-soma-row pb-3">
              <strong className="text-soma-lg font-semibold">
                {enc ? `Visit #${enc.token_number}` : 'Visit'}
              </strong>{' '}
              <span className="text-soma-sm tabular-nums text-soma-muted">
                {formatDateIst(v.dateIso)}
                {enc ? ` · ${enc.status.replace('_', ' ')}` : ''}
              </span>
              {v.doctorLabel && (
                <p className="text-soma-sm text-soma-muted">{`Doctor: ${v.doctorLabel}`}</p>
              )}
              {vitalsText && (
                <p className="text-soma-sm tabular-nums text-soma-muted">{vitalsText}</p>
              )}
              <p className="text-soma-sm text-soma-muted">No approved prescription saved.</p>
            </article>
          );
        }
        const diag =
          rx.structured_rx.diagnosis?.[0]?.text ??
          rx.structured_rx.chief_complaints?.[0]?.text ??
          'OPD Consultation';
        const complaints = rx.structured_rx.chief_complaints.map((c) => c.text).join(', ');
        const tests = rx.structured_rx.investigations.map((i) => i.name).join(', ');
        const advice = rx.structured_rx.advice.map((a) => a.text).join(', ');
        const medsSummary = rx.structured_rx.medications
          .map((m) => {
            const name = m.brand ?? m.generic_salt ?? 'Medicine';
            const bits = [m.frequency, formatDuration(m.duration)].filter(Boolean).join(' · ');
            return bits ? `${name} (${bits})` : name;
          })
          .join(', ');
        return (
          <article key={v.key} className="border-b border-soma-row pb-3">
            <strong className="text-soma-lg font-semibold">{diag}</strong>{' '}
            <span className="text-soma-sm tabular-nums text-soma-muted">
              {formatDateIst(v.dateIso)}
            </span>
            {v.doctorLabel && (
              <p className="text-soma-sm text-soma-muted">{`Doctor: ${v.doctorLabel}`}</p>
            )}
            {vitalsText && (
              <p className="text-soma-sm tabular-nums text-soma-muted">{vitalsText}</p>
            )}
            {complaints && <p className="text-soma-sm text-soma-muted">{`C/o: ${complaints}`}</p>}
            <p>{medsSummary || 'Advice only'}</p>
            {tests && <p className="text-soma-sm text-soma-muted">{`Tests: ${tests}`}</p>}
            {advice && <p className="text-soma-sm text-soma-muted">{`Advice: ${advice}`}</p>}
            <div className="flex flex-wrap gap-5 print:hidden">
              <WordAction onClick={() => onRepeat(rx.id)}>Repeat Rx</WordAction>
              {rx.may_send !== false && (
                <>
                  <WordAction
                    busy={openingPdfId === rx.id}
                    busyLabel="Opening"
                    disabled={openingPdfId !== null && openingPdfId !== rx.id}
                    onClick={() => onOpenPdf(rx)}
                  >
                    Open PDF
                  </WordAction>
                  <WordAction onClick={() => onReprint(rx.id)}>Print again</WordAction>
                  <WordAction
                    busy={sendingId === rx.id}
                    busyLabel="Opening"
                    disabled={sendingId !== null && sendingId !== rx.id}
                    onClick={() => onWhatsApp(rx.id)}
                  >
                    WhatsApp
                  </WordAction>
                </>
              )}
            </div>
          </article>
        );
      })}
      {hasMore && <WordAction onClick={showMore}>Show {PAGE_ROWS} more</WordAction>}
    </div>
  );
}

/** Adds one allergy to the open patient. Anyone in the clinic may, also a doctor (T-129). */
function AddAllergy({
  patientId,
  onSaved,
}: {
  patientId: string;
  onSaved: (allergies: PatientSummary['allergies']) => void;
}) {
  const [open, setOpen] = useState(false);
  const [substance, setSubstance] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!substance.trim()) return setError('Type what the patient is allergic to.');
    setSaving(true);
    setError(null);
    try {
      onSaved(await addPatientAllergy(patientId, substance.trim()));
      setSubstance('');
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The allergy was not saved. Try again.');
    } finally {
      setSaving(false);
    }
  };

  if (!open) return <WordAction onClick={() => setOpen(true)}>Add allergy</WordAction>;
  return (
    <form onSubmit={(e) => void save(e)} className="flex flex-col gap-2">
      <Field
        label="Allergic to"
        autoFocus
        maxLength={120}
        value={substance}
        onChange={(e) => setSubstance(e.target.value)}
      />
      {error ? <MessageLine tone="danger" lead={error} /> : null}
      <div className="flex gap-6">
        <WordAction type="submit" busy={saving} busyLabel="Saving">
          Save allergy
        </WordAction>
        <WordAction onClick={() => setOpen(false)}>Cancel</WordAction>
      </div>
    </form>
  );
}

function EditPatientDialog({
  patient,
  onClose,
  onSaved,
}: {
  patient: PatientDetailDto['patient'];
  onClose: () => void;
  onSaved: (updated: PatientSummary) => void;
}) {
  const [fullName, setFullName] = useState(patient.full_name);
  const [phone, setPhone] = useState(patient.phone);
  const [age, setAge] = useState(patient.age_years !== null ? String(patient.age_years) : '');
  const [sex, setSex] = useState<Sex | ''>(patient.sex ?? '');
  const [weight, setWeight] = useState(patient.weight_kg !== null ? String(patient.weight_kg) : '');
  const [abha, setAbha] = useState(patient.abha_number ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!fullName.trim()) return setError('Enter the patient name.');
    if (!phone.trim()) return setError('Enter the mobile number.');
    setSaving(true);
    setError(null);
    try {
      const updated = await updatePatientDetails(patient.id, {
        full_name: fullName.trim(),
        phone: phone.trim(),
        age_years: age.trim() ? Number.parseInt(age, 10) : null,
        sex: sex || null,
        weight_kg: weight.trim() ? Number.parseFloat(weight) : null,
        abha_number: abha.trim() || null,
      });
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update patient details.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      title="Edit patient details"
      onClose={() => {
        if (!saving) onClose();
      }}
      actions={
        <>
          <WordAction disabled={saving} onClick={onClose}>
            Cancel
          </WordAction>
          <FilledButton type="submit" form="edit-patient-form" busy={saving} busyLabel="Saving…">
            Save details
          </FilledButton>
        </>
      }
    >
      <form
        id="edit-patient-form"
        onSubmit={(e) => void submit(e)}
        className="grid gap-3 sm:grid-cols-2"
      >
        <Field
          label="Full name"
          required
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          className="sm:col-span-2"
        />
        <Field
          label="Mobile (+91)"
          required
          type="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
        <Field
          label="ABHA number (optional)"
          value={abha}
          onChange={(e) => setAbha(e.target.value)}
          placeholder="91-0000-0000-0000"
        />
        <Field
          label="Age (yrs)"
          type="number"
          min={0}
          max={130}
          value={age}
          onChange={(e) => setAge(e.target.value)}
        />
        <SelectField label="Sex" value={sex} onChange={(e) => setSex(e.target.value as Sex | '')}>
          <option value="">Select...</option>
          <option value="male">Male</option>
          <option value="female">Female</option>
          <option value="other">Other</option>
        </SelectField>
        <Field
          label="Weight (kg)"
          type="number"
          step="0.1"
          min={0.5}
          max={400}
          value={weight}
          onChange={(e) => setWeight(e.target.value)}
        />
        {error && (
          <div className="sm:col-span-2">
            <MessageLine tone="danger" lead={error} />
          </div>
        )}
      </form>
    </Dialog>
  );
}

export function PatientsPage({
  selectedPatientId = null,
  onNavigate,
  enabledDocks,
  liveDocks,
  initialData,
}: PatientsPageProps) {
  const [patientsList, setPatientsList] = useState<PatientSummary[]>(initialData?.patients ?? []);
  const [activeId, setActiveId] = useState<string | null>(
    selectedPatientId ?? initialData?.detail?.patient.id ?? initialData?.patients[0]?.id ?? null,
  );
  const [detail, setDetail] = useState<PatientDetailDto | null>(initialData?.detail ?? null);
  const [loadingList, setLoadingList] = useState(!initialData);
  /** Adding patients and tokens is offered once the server says this person may. */
  const [frontDesk, setFrontDesk] = useState(Boolean(initialData));
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [query, setQuery] = useState('');
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyDoctor, setHistoryDoctor] = useState('all');
  const [fullView, setFullView] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [results, setResults] = useState<PatientSummary[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [tab, setTab] = useState<'visits' | 'vitals' | 'past' | 'consent' | 'more'>('visits');
  const openedId = useRef(selectedPatientId);
  /** Set when the person picks a patient, so a narrow screen can move to the chart. */
  const showChart = useRef(false);
  const chartName = useRef<HTMLHeadingElement>(null);
  /** The chart on screen, for the loader to go back to when another one cannot be read. */
  const shownChart = useRef<string | null>(initialData?.detail?.patient.id ?? null);
  const [chartError, setChartError] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [activeDocks, setActiveDocks] = useState<string[]>([...(enabledDocks ?? [])]);
  /** Until the clinic's features are loaded, "not on" doesn't mean "switched off". */
  const [docksKnown, setDocksKnown] = useState(enabledDocks !== undefined);

  // New patient / edit dialog state
  const [showNewForm, setShowNewForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newAge, setNewAge] = useState('');
  const [newSex, setNewSex] = useState<Sex | ''>('');
  const [newAllergy, setNewAllergy] = useState('');
  const [creating, setCreating] = useState(false);
  const [editingPatient, setEditingPatient] = useState(false);

  // DPDP + print state
  const [confirmErase, setConfirmErase] = useState(false);
  const [reprintRxId, setReprintRxId] = useState<string | null>(null);
  const [reprintApprover, setReprintApprover] = useState<RxApprover | null>(null);
  const [openingPdfId, setOpeningPdfId] = useState<string | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);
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

  const handleOpenPastPdf = async (rx: PatientDetailDto['prescriptions'][number]) => {
    setOpeningPdfId(rx.id);
    try {
      await openPastRxPdf({ prescriptionId: rx.id, version: rx.version });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not open this prescription PDF.');
    } finally {
      setOpeningPdfId(null);
    }
  };

  const handleWhatsApp = async (rxId: string) => {
    const chat = whatsAppTab();
    setSendingId(rxId);
    try {
      chat.open(await createRxLink(rxId));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not make the WhatsApp message');
    } finally {
      chat.close();
      setSendingId(null);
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
      setListError(null);
      try {
        const [page, docks] = await Promise.all([
          fetchPatientPage(),
          enabledDocks ? Promise.resolve([...enabledDocks]) : fetchEnabledDocks(),
        ]);
        if (cancelled) return;
        setPatientsList(page.patients);
        setFrontDesk(page.front_desk);
        setCursor(page.next_cursor);
        setActiveDocks(docks.length > 0 ? docks : devEnabledDocks());
        setDocksKnown(true);
        const first = page.patients[0];
        if (!openedId.current && first) setActiveId((current) => current ?? first.id);
      } catch (err) {
        if (!cancelled) {
          setListError(err instanceof Error ? err.message : 'Unable to load patients');
        }
      } finally {
        if (!cancelled) setLoadingList(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialData, enabledDocks, retry]);

  useEffect(() => {
    if (!liveDocks) return;
    setActiveDocks([...liveDocks]);
    setDocksKnown(true);
  }, [liveDocks]);

  // The server searches all the clinic's patients, not only the ones loaded here.
  const term = query.trim();
  useEffect(() => {
    setResults(null);
    setSearchError(null);
    if (!term) return;
    let stale = false;
    const timer = setTimeout(() => {
      fetchPatients(term)
        .then((rows) => {
          if (!stale) setResults(rows);
        })
        .catch((err: unknown) => {
          if (!stale) setSearchError(err instanceof Error ? err.message : 'Search did not work');
        });
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [term, retry]);

  const loadOlder = async (): Promise<boolean> => {
    if (!cursor) return false;
    try {
      const page = await fetchPatientPage({ cursor });
      setPatientsList((prev) => {
        const have = new Set(prev.map((p) => p.id));
        return [...prev, ...page.patients.filter((p) => !have.has(p.id))];
      });
      setCursor(page.next_cursor);
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load patients');
      return false;
    }
  };

  useEffect(() => {
    if (initialData?.detail && activeId === initialData.detail.patient.id) return;
    if (!activeId) {
      shownChart.current = null;
      setDetail(null);
      return;
    }
    // Back on the chart that is already shown, after another one could not be read.
    if (shownChart.current === activeId) {
      setLoadingDetail(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      setLoadingDetail(true);
      setTab('visits');
      setHistoryQuery('');
      setHistoryDoctor('all');
      setConfirmErase(false);
      setErrorMsg(null);
      setChartError(null);
      try {
        const loaded = await fetchPatientDetail(activeId);
        if (!cancelled) {
          shownChart.current = loaded.patient.id;
          setDetail(loaded);
        }
      } catch (err) {
        if (!cancelled) {
          setChartError(err instanceof Error ? err.message : 'Unable to load patient chart');
          const shown = shownChart.current;
          if (shown) {
            showChart.current = false;
            setActiveId(shown);
            onNavigate?.(`/patients/${shown}`);
          }
        }
      } finally {
        if (!cancelled) setLoadingDetail(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeId, initialData]);

  useEffect(() => {
    if (!showChart.current || loadingDetail || detail?.patient.id !== activeId) return;
    showChart.current = false;
    if (window.matchMedia('(max-width: 1023px)').matches) chartName.current?.focus();
  }, [activeId, detail, loadingDetail]);

  const rows = term ? results : patientsList;

  const selectPatient = (id: string) => {
    showChart.current = true;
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
      setQuery('');
      setShowNewForm(false);
      setNewName('');
      setNewPhone('');
      setNewAge('');
      setNewSex('');
      setNewAllergy('');
      selectPatient(created.id);
      showToast(
        created.patient_code
          ? `Patient added (${created.patient_code})`
          : 'Patient added to directory',
      );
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
    setBusyAction(true);
    try {
      const data = await exportPatientBundle(patientId);
      if (typeof document !== 'undefined') {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `patient-${detail?.patient.patient_code ?? patientId}.json`;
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
      setConfirmErase(false);
      if (mode === 'deleted') {
        setPatientsList((prev) => prev.filter((p) => p.id !== patientId));
        setResults((prev) => prev?.filter((p) => p.id !== patientId) ?? null);
        setActiveId(null);
        setFullView(false);
        shownChart.current = null;
        setDetail(null);
        if (onNavigate) onNavigate('/patients');
        showToast('Patient record deleted (DPDP)');
      } else {
        const blank = (p: PatientSummary) =>
          p.id === patientId
            ? { ...p, full_name: 'Erased Patient', phone: '+910000000000', allergies: [] }
            : p;
        setPatientsList((prev) => prev.map(blank));
        setResults((prev) => prev?.map(blank) ?? null);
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

  const copyPatientCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      showToast(`Copied ${code}`);
    } catch {
      showToast(`Patient ID: ${code}`);
    }
  };

  const allVisits = useMemo(
    () => (detail ? buildVisits(detail.encounters, detail.prescriptions) : []),
    [detail],
  );
  const visitDoctors = useMemo(() => {
    const map = new Map<string, string>();
    for (const v of allVisits) {
      if (v.doctorKey && v.doctorLabel && !map.has(v.doctorKey)) {
        map.set(v.doctorKey, v.doctorLabel);
      }
    }
    return [...map.entries()];
  }, [allVisits]);
  const filteredVisits = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    return allVisits.filter((v) => {
      if (historyDoctor !== 'all' && v.doctorKey !== historyDoctor) return false;
      if (q && !v.searchText.includes(q)) return false;
      return true;
    });
  }, [allVisits, historyQuery, historyDoctor]);

  const bpSeries = detail ? vitalSeries(detail.encounters, 'bp_systolic') : [];
  const vitalsAsWritten = detail?.encounters.flatMap((e) => e.vitals_unread ?? []) ?? [];
  const pulseSeries = detail ? vitalSeries(detail.encounters, 'pulse_bpm') : [];
  const weightSeries = detail ? vitalSeries(detail.encounters, 'weight_kg') : [];
  const reprintRx = detail?.prescriptions.find((rx) => rx.id === reprintRxId) ?? null;

  return (
    <>
      <OfflineMessage offline={isOffline} />
      <DockProvider docks={webDocks} enabled={activeDocks}>
        <div className="flex flex-1 flex-col items-stretch lg:flex-row">
          {!fullView && (
            <main className="flex min-w-0 flex-1 flex-col gap-4 px-4 py-5 md:px-6 print:hidden">
              <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
                <h1 className="mr-auto font-soma-head text-soma-title">Patients</h1>
                <Field
                  type="search"
                  label="Search patients"
                  placeholder="Name, Patient ID, phone or ABHA"
                  autoComplete="off"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="w-full sm:w-72"
                />
                {frontDesk && !showNewForm && (
                  <FilledButton onClick={() => setShowNewForm(true)}>New patient</FilledButton>
                )}
              </div>

              {errorMsg ? <MessageLine tone="danger" lead={errorMsg} /> : null}

              {showNewForm ? (
                <Area aria-label="Register patient">
                  <form onSubmit={handleCreatePatient} className="grid gap-4 sm:grid-cols-2">
                    <h2 className="text-soma-h2 font-semibold sm:col-span-2">Register patient</h2>
                    <Field
                      label="Full name"
                      required
                      autoFocus
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                    />
                    <Field
                      label="Mobile (+91)"
                      required
                      type="tel"
                      value={newPhone}
                      onChange={(e) => setNewPhone(e.target.value)}
                      placeholder="+919000011223"
                    />
                    <Field
                      label="Age (yrs)"
                      type="number"
                      min={0}
                      max={130}
                      value={newAge}
                      onChange={(e) => setNewAge(e.target.value)}
                    />
                    <SelectField
                      label="Sex"
                      value={newSex}
                      onChange={(e) => setNewSex(e.target.value as Sex | '')}
                    >
                      <option value="">Select...</option>
                      <option value="male">Male</option>
                      <option value="female">Female</option>
                      <option value="other">Other</option>
                    </SelectField>
                    <Field
                      label="Known allergy (optional)"
                      value={newAllergy}
                      onChange={(e) => setNewAllergy(e.target.value)}
                      className="sm:col-span-2"
                    />
                    <div className="flex justify-end gap-6 sm:col-span-2">
                      <WordAction onClick={() => setShowNewForm(false)}>Cancel</WordAction>
                      <FilledButton type="submit" busy={creating} busyLabel="Saving">
                        Save patient
                      </FilledButton>
                    </div>
                  </form>
                </Area>
              ) : null}

              {!term && listError ? (
                <MessageLine tone="danger" lead={listError}>
                  <WordAction onClick={() => setRetry((n) => n + 1)}>Try again</WordAction>
                </MessageLine>
              ) : term && searchError ? (
                <MessageLine tone="danger" lead={searchError}>
                  <WordAction onClick={() => setRetry((n) => n + 1)}>Try again</WordAction>
                </MessageLine>
              ) : loadingList || rows === null ? (
                <SkeletonRows rows={6} label={term ? 'Searching patients' : 'Loading patients'} />
              ) : rows.length === 0 ? (
                <p role="status" className="text-soma-muted">
                  {term ? 'No patients match your search.' : 'No patients yet.'}
                </p>
              ) : (
                <>
                  <PatientTable
                    key={term}
                    rows={rows}
                    activeId={activeId}
                    busy={busyAction}
                    hasOlder={!term && cursor !== null}
                    onOlder={loadOlder}
                    onSelect={selectPatient}
                    onQueue={frontDesk ? (p) => void handleAddToQueue(p) : undefined}
                  />
                  {term && rows.length >= SEARCH_LIMIT ? (
                    <p role="status" className="text-soma-sm text-soma-muted">
                      Showing the first {SEARCH_LIMIT}. Type more to narrow the list.
                    </p>
                  ) : null}
                </>
              )}
            </main>
          )}

          <aside
            aria-label="Patient chart"
            className={cn(
              'flex min-w-0 flex-col gap-4 bg-soma-wash px-4 py-5 md:px-7',
              fullView ? 'flex-1' : 'lg:w-[380px] lg:shrink-0',
            )}
          >
            {fullView && (
              <div className="flex flex-wrap items-center gap-4 print:hidden">
                <WordAction
                  onClick={() => {
                    setFullView(false);
                    if (onNavigate) onNavigate('/patients');
                  }}
                >
                  All patients
                </WordAction>
              </div>
            )}

            {chartError ? (
              <div className="print:hidden">
                <MessageLine tone="danger" lead={chartError} />
              </div>
            ) : null}
            {loadingDetail ? (
              <div role="status" aria-label="Loading patient chart" className="flex flex-col gap-3">
                <Skeleton width={200} height={28} />
                <Skeleton width={140} />
                <Skeleton />
                <Skeleton />
              </div>
            ) : !detail ? (
              <p className="text-soma-muted">
                Select a patient from the directory to open their chart.
              </p>
            ) : (
              <>
                <div className={cn(reprintRx && 'print:hidden')}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 ref={chartName} tabIndex={-1} className="font-soma-head text-soma-title">
                      {patientTitle(detail.patient)}
                    </h2>
                    {!fullView && (
                      <WordAction className="print:hidden" onClick={() => setFullView(true)}>
                        Full record
                      </WordAction>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 text-soma-sm tabular-nums">
                    {detail.patient.patient_code ? (
                      <span className="inline-flex items-center gap-2 font-semibold text-soma-ink">
                        <span>{`ID: ${detail.patient.patient_code}`}</span>
                        <WordAction
                          className="min-h-[32px] text-soma-sm print:hidden"
                          onClick={() => void copyPatientCode(detail.patient.patient_code ?? '')}
                        >
                          Copy ID
                        </WordAction>
                      </span>
                    ) : null}
                    <span>{detail.patient.phone}</span>
                    {whatsAppUrl(detail.patient.phone) ? (
                      <a
                        href={whatsAppUrl(detail.patient.phone) ?? undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[32px] items-center font-semibold text-soma-pen underline-offset-4 hover:underline print:hidden"
                      >
                        Message on WhatsApp
                      </a>
                    ) : null}
                    {detail.patient.abha_number ? (
                      <span>{`ABHA ${detail.patient.abha_number}`}</span>
                    ) : null}
                  </div>
                  {detail.patient.allergies.map((a) => (
                    <strong key={a.substance} className="block font-semibold text-soma-red">
                      {`Allergy: ${a.substance}`}
                    </strong>
                  ))}
                  <div className="flex flex-wrap items-center gap-x-5 print:hidden">
                    <AddAllergy
                      key={detail.patient.id}
                      patientId={detail.patient.id}
                      onSaved={(allergies) => {
                        const { id } = detail.patient;
                        const update = (p: PatientSummary) =>
                          p.id === id ? { ...p, allergies } : p;
                        setDetail((d) =>
                          d?.patient.id === id ? { ...d, patient: { ...d.patient, allergies } } : d,
                        );
                        setPatientsList((prev) => prev.map(update));
                        setResults((prev) => prev?.map(update) ?? null);
                        showToast('Allergy saved');
                      }}
                    />
                    {detail.patient.phone !== '+910000000000' && (
                      <WordAction onClick={() => setEditingPatient(true)}>Edit details</WordAction>
                    )}
                    {frontDesk && detail.patient.phone !== '+910000000000' && (
                      <WordAction
                        disabled={busyAction}
                        onClick={() =>
                          void handleAddToQueue({
                            ...detail.patient,
                            last_visit_at: null,
                            family_count: 1,
                          })
                        }
                      >
                        Add to queue
                      </WordAction>
                    )}
                  </div>
                </div>

                {detail.familyMembers.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-x-4 print:hidden">
                    <span className="text-soma-sm text-soma-muted">Family</span>
                    {detail.familyMembers.map((f) => (
                      <WordAction key={f.id} onClick={() => selectPatient(f.id)}>
                        {f.patient_code ? `${f.full_name} (${f.patient_code})` : f.full_name}
                      </WordAction>
                    ))}
                  </div>
                ) : null}

                <Tabs
                  label="Patient record"
                  // Five names can be wider than this panel: none may be cut off.
                  className={cn('[&_[role=tablist]]:flex-wrap', reprintRx && 'print:hidden')}
                  value={tab}
                  onChange={(next) => {
                    setTab(next);
                    setConfirmErase(false);
                  }}
                  tabs={[
                    {
                      id: 'visits',
                      label: 'Visits',
                      content: (
                        <div className="flex flex-col gap-3">
                          {allVisits.length > 0 && (
                            <div className="flex flex-wrap items-end gap-3 print:hidden">
                              <Field
                                type="search"
                                label="Search history"
                                placeholder="Diagnosis, medicine, test, or doctor"
                                value={historyQuery}
                                onChange={(e) => setHistoryQuery(e.target.value)}
                                className="min-w-0 flex-1"
                              />
                              {visitDoctors.length > 1 && (
                                <SelectField
                                  label="Doctor"
                                  value={historyDoctor}
                                  onChange={(e) => setHistoryDoctor(e.target.value)}
                                >
                                  <option value="all">All doctors</option>
                                  {visitDoctors.map(([key, label]) => (
                                    <option key={key} value={key}>
                                      {label}
                                    </option>
                                  ))}
                                </SelectField>
                              )}
                            </div>
                          )}
                          {allVisits.length === 0 ? (
                            <p className="text-soma-muted">
                              No visits or prescriptions recorded yet.
                            </p>
                          ) : filteredVisits.length === 0 ? (
                            <p className="text-soma-muted">No matching visits found.</p>
                          ) : (
                            <VisitList
                              key={detail.patient.id}
                              visits={filteredVisits}
                              openingPdfId={openingPdfId}
                              sendingId={sendingId}
                              onWhatsApp={(rxId) => void handleWhatsApp(rxId)}
                              onRepeat={(rxId) => {
                                if (onNavigate) onNavigate(`/consult?repeatRx=${rxId}`);
                                showToast('Prescription queued for repeat');
                              }}
                              onReprint={(rxId) => void handleReprint(rxId)}
                              onOpenPdf={(rx) => void handleOpenPastPdf(rx)}
                            />
                          )}
                        </div>
                      ),
                    },
                    {
                      id: 'vitals',
                      label: 'Vitals',
                      content:
                        bpSeries.length +
                          pulseSeries.length +
                          weightSeries.length +
                          vitalsAsWritten.length ===
                        0 ? (
                          <p className="text-soma-muted">No vitals recorded yet.</p>
                        ) : (
                          <>
                            <VitalsSparkline label="Upper BP" values={bpSeries} unit="mmHg" />
                            <VitalsSparkline label="Pulse" values={pulseSeries} unit="bpm" />
                            <VitalsSparkline label="Weight" values={weightSeries} unit="kg" />
                            {vitalsAsWritten.length > 0 && (
                              <p className="py-2 text-soma-muted">
                                {`Saved, but not as a full reading: ${vitalsAsWritten.join(', ')}`}
                              </p>
                            )}
                          </>
                        ),
                    },
                    // Nobody loses sight of what was recorded with a feature that is off now.
                    ...(docksKnown && hasPastRecords(webDocks, activeDocks)
                      ? [
                          {
                            id: 'past' as const,
                            label: 'Past records',
                            content: (
                              <div className="flex flex-col gap-5">
                                <p className="text-soma-sm text-soma-muted">
                                  From features that are switched off. You can read these, not
                                  change them.
                                </p>
                                <PastRecords
                                  key={detail.patient.id}
                                  patientId={detail.patient.id}
                                />
                              </div>
                            ),
                          },
                        ]
                      : []),
                    {
                      id: 'consent',
                      label: 'Consent',
                      content: (
                        <PatientConsents
                          key={detail.patient.id}
                          patientId={detail.patient.id}
                          offline={isOffline}
                        />
                      ),
                    },
                    {
                      id: 'more',
                      label: 'More',
                      content: (
                        <div className="flex flex-col items-start gap-2 print:hidden">
                          <WordAction
                            disabled={busyAction}
                            onClick={() => void handleExport(detail.patient.id)}
                          >
                            Export this record
                          </WordAction>
                          {!confirmErase ? (
                            <WordAction
                              className="text-soma-red hover:text-soma-red"
                              onClick={() => setConfirmErase(true)}
                            >
                              Delete or erase this patient
                            </WordAction>
                          ) : (
                            <>
                              <p className="text-soma-red">
                                This cannot be undone. A patient with records is erased: name and
                                contact details are removed.
                              </p>
                              <div className="flex flex-wrap gap-6">
                                <WordAction
                                  disabled={busyAction}
                                  className="text-soma-red hover:text-soma-red"
                                  onClick={() => void handleDeleteOrErase(detail.patient.id)}
                                >
                                  Yes, delete or erase
                                </WordAction>
                                <WordAction onClick={() => setConfirmErase(false)}>
                                  Keep this patient
                                </WordAction>
                              </div>
                            </>
                          )}
                        </div>
                      ),
                    },
                  ]}
                />

                {/* What the clinic's add-ons show about this patient (lab reports, vitals, follow-ups). */}
                <div className={cn(reprintRx && 'print:hidden')}>
                  <DockSlot
                    key={detail.patient.id}
                    name="patient.profile.tab"
                    props={{ patientId: detail.patient.id }}
                  />
                </div>

                {reprintRx && reprintApprover ? (
                  <div className="hidden border-t border-soma-row pt-3 print:block">
                    <h3 className="text-soma-h2 font-semibold">Reprint a prescription</h3>
                    <p>
                      {detail.patient.full_name}
                      {detail.patient.patient_code
                        ? ` · ${detail.patient.patient_code}`
                        : ''} · {detail.patient.phone}
                    </p>
                    <ul className="mt-2 list-disc pl-5">
                      {reprintRx.structured_rx.medications.map((m, idx) => (
                        <li key={idx}>
                          {m.brand ?? m.generic_salt} —{' '}
                          {[
                            m.dose,
                            m.frequency,
                            formatDuration(m.duration),
                            formatNotWritten(m, 'en'),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2" data-testid="reprint-approver">
                      {reprintApprover.name}, {reprintApprover.qualifications.join(', ')} ·{' '}
                      {reprintApprover.council} · Reg. No. {reprintApprover.registration_number}
                    </p>
                  </div>
                ) : null}
              </>
            )}
          </aside>
        </div>
      </DockProvider>

      {editingPatient && detail && (
        <EditPatientDialog
          patient={detail.patient}
          onClose={() => setEditingPatient(false)}
          onSaved={(updated) => {
            setEditingPatient(false);
            setDetail((d) => (d?.patient.id === updated.id ? { ...d, patient: updated } : d));
            setPatientsList((prev) =>
              prev.map((p) => (p.id === updated.id ? { ...p, ...updated } : p)),
            );
            setResults((prev) =>
              prev ? prev.map((p) => (p.id === updated.id ? { ...p, ...updated } : p)) : null,
            );
            showToast('Patient details saved');
          }}
        />
      )}

      {toastMsg ? (
        <div className="fixed inset-x-4 bottom-4 z-40 mx-auto max-w-md print:hidden">
          <MessageLine lead={toastMsg} />
        </div>
      ) : null}
    </>
  );
}
