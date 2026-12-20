import { DockSlot, useDockSlotFilled, type ConsultSlotProps } from '@clinic-os/dock-sdk/react';
import type { SafetyAlert } from '@clinic-os/safety';
import { approvalBlockers, blockerSummary, type OverrideReason } from '@clinic-os/scribe';
import { cn } from '@clinic-os/ui';
import { ChevronDown, Mic, MoreHorizontal, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConsultApiError, consultApi, type ConsultQueueItem, type ConsultView } from './api';
import { MedicineTable, Popover } from './MedicineTable';
import {
  FOLLOW_UP_OPTIONS,
  draftFromSlot,
  emptyForm,
  formFromRx,
  mergeDraft,
  rxFromForm,
  type ConsultForm,
} from './model';
import { RxPaper, patientLine } from './RxPaper';

/*
 * A2 Doctor Consultation Workspace (T-022, designs/stitch a2_doctor_consultation_minimalist,
 * FRONTEND-DESIGN-SPEC A2). Left: a plain fillable form; right: the live prescription sheet.
 * Approve stays disabled while approvalBlockers() lists anything: a null required field
 * (ApprovableRxSchema), a block-severity safety alert without an override reason, or an
 * ungrounded AI row not yet kept. Safety alerts always come from the server's deterministic
 * re-check of the exact Rx on screen; the server re-checks again on approve.
 */

export interface ConsultPageProps {
  encounterId: string | null;
  onNavigate: (path: string) => void;
  /** Hand-off to print / WhatsApp (T-024). */
  onApproved?: (prescription: { id: string; version: number }) => void;
  /** Fixed date for screenshots. */
  today?: Date;
}

type Status =
  { kind: 'loading' } | { kind: 'ready' } | { kind: 'error'; message: string; signIn?: boolean };

const VITAL_LABELS: readonly [RegExp, (v: string) => string][] = [
  [/^bp$/i, (v) => `BP ${v}`],
  [/^(temp|temperature|temp_f)$/i, (v) => `${v}°F`],
  [/^(pulse|hr)$/i, (v) => `${v} bpm`],
  [/^spo2$/i, (v) => `SpO₂ ${v}%`],
  [/^(weight|weight_kg)$/i, (v) => `${v}kg`],
];

function vitalsLine(view: ConsultView): string {
  const parts: string[] = [];
  let weight = false;
  for (const [re, fmt] of VITAL_LABELS) {
    const entry = Object.entries(view.encounter.vitals).find(([k]) => re.test(k));
    if (entry && entry[1] !== '' && entry[1] !== undefined) {
      parts.push(fmt(String(entry[1])));
      if (/weight/i.test(entry[0])) weight = true;
    }
  }
  if (!weight && view.patient.weight_kg !== null) parts.push(`${view.patient.weight_kg}kg`);
  return parts.join(' · ');
}

const waitMinutes = (iso: string) =>
  Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));

function QueuePill({
  queue,
  currentId,
  onPick,
}: {
  queue: ConsultQueueItem[];
  currentId: string | null;
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-gutter-xs h-9 px-gutter-md rounded border border-light-outline-variant bg-light-surface hover:bg-light-surface-container-low font-label text-label-sm text-light-on-surface transition-colors duration-state-change"
      >
        <span>Queue ({queue.length})</span>
        <ChevronDown className="w-4 h-4 text-light-outline" aria-hidden="true" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} label="Queue" className="w-64 top-11">
        {queue.length === 0 ? (
          <p className="px-gutter-sm py-gutter-xs font-body text-body-sm text-light-on-surface-variant">
            No one waiting.
          </p>
        ) : (
          queue.map((q) => {
            const line = `${q.full_name}${q.age_years !== null ? ` · ${q.age_years}${q.sex ? q.sex[0]?.toUpperCase() : ''}` : ''}`;
            const now = q.encounter_id === currentId;
            return (
              <button
                key={q.encounter_id}
                type="button"
                onClick={() => {
                  setOpen(false);
                  onPick(q.encounter_id);
                }}
                className={cn(
                  'w-full text-left px-gutter-sm py-gutter-xs rounded flex items-center justify-between font-body text-body-sm',
                  now
                    ? 'bg-light-primary-container text-light-on-primary-container'
                    : 'hover:bg-light-surface-container text-light-on-surface',
                )}
              >
                <span>{line}</span>
                <span className="font-mono text-mono-sm tabular-nums text-light-outline">
                  {now ? 'Now' : `${waitMinutes(q.created_at)}m`}
                </span>
              </button>
            );
          })
        )}
      </Popover>
    </div>
  );
}

export function ConsultPage({ encounterId, onNavigate, onApproved, today }: ConsultPageProps) {
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [queue, setQueue] = useState<ConsultQueueItem[]>([]);
  const [view, setView] = useState<ConsultView | null>(null);
  const [form, setForm] = useState<ConsultForm>(emptyForm);
  const [overrides, setOverrides] = useState<Record<string, OverrideReason>>({});
  const [rev, setRev] = useState(0);
  const [checked, setChecked] = useState<{ rev: number; alerts: SafetyAlert[] } | null>(null);
  const [checkError, setCheckError] = useState(false);
  const [approved, setApproved] = useState<{ version: number; at: string } | null>(null);
  const [busy, setBusy] = useState<'approve' | 'save' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [panel, setPanel] = useState<'capture' | 'dictate' | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  const captureAvailable = useDockSlotFilled('consult.capture');
  const dictateAvailable = useDockSlotFilled('consult.dictate');

  // ───────────── Load ─────────────
  useEffect(() => {
    let live = true;
    setStatus({ kind: 'loading' });
    setView(null);
    setApproved(null);
    setOverrides({});
    setChecked(null);
    setNotice(null);
    setPanel(null);
    void consultApi
      .queue()
      .then((q) => live && setQueue(q))
      .catch(() => undefined);
    if (!encounterId) {
      setStatus({ kind: 'ready' });
      return () => {
        live = false;
      };
    }
    void (async () => {
      try {
        let v = await consultApi.view(encounterId);
        if (v.encounter.status === 'waiting') {
          await consultApi.start(encounterId);
          v = { ...v, encounter: { ...v.encounter, status: 'in_consult' } };
        }
        if (!live) return;
        const p = v.prescription;
        const ai = v.ai_draft;
        let next: ConsultForm;
        if (
          p &&
          ai &&
          p.status === 'draft' &&
          JSON.stringify(p.structured_rx) === JSON.stringify(ai.rx)
        ) {
          next = formFromRx(ai.rx, ai.review, { fromAi: true });
        } else if (p) {
          next = formFromRx(p.structured_rx, null, { fromAi: false });
        } else if (ai) {
          next = formFromRx(ai.rx, ai.review, { fromAi: true });
        } else {
          next = emptyForm();
        }
        setView(v);
        setForm(next);
        setRev((r) => r + 1);
        if (p?.status === 'approved') setApproved({ version: p.version, at: p.approved_at ?? '' });
        setStatus({ kind: 'ready' });
      } catch (err) {
        if (!live) return;
        const e = err instanceof ConsultApiError ? err : null;
        setStatus({
          kind: 'error',
          message:
            e?.status === 404
              ? 'This consultation was not found.'
              : e?.status === 401
                ? 'Please sign in to continue.'
                : e?.status === 403
                  ? 'Only doctors can open the consultation workspace.'
                  : 'Could not open this consultation. Try again.',
          ...(e?.status === 401 ? { signIn: true } : {}),
        });
      }
    })();
    return () => {
      live = false;
    };
  }, [encounterId]);

  const rx = useMemo(() => rxFromForm(form), [form]);
  const drugIds = useMemo(() => form.rows.map((r) => r.drugId), [form.rows]);
  const edit = useCallback((patch: Partial<ConsultForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setRev((r) => r + 1);
  }, []);

  // ───────────── Deterministic safety re-check after every edit ─────────────
  useEffect(() => {
    if (!encounterId || !view || approved) return;
    let live = true;
    const myRev = rev;
    const t = setTimeout(() => {
      consultApi
        .check(encounterId, { rx, drug_ids: drugIds, overrides: {} })
        .then((r) => {
          if (!live) return;
          setChecked({ rev: myRev, alerts: r.alerts });
          setCheckError(false);
        })
        .catch(() => live && setCheckError(true));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // rev changes with every edit; rx/drugIds are derived from the same form state.
  }, [rev, encounterId, view, approved]);

  const alerts = checked?.alerts ?? [];
  const unconfirmed = form.rows.flatMap((r, i) => (r.unconfirmed ? [i] : []));
  const blockers = approvalBlockers({ rx, alerts, overrides, unconfirmed });
  const fresh = checked !== null && checked.rev === rev && !checkError;
  const canApprove = Boolean(view) && !approved && busy === null && fresh && blockers.length === 0;
  const footerText = approved
    ? `Approved · version ${approved.version}`
    : checkError
      ? 'Safety check unavailable. Approve is paused.'
      : !fresh
        ? 'Checking…'
        : blockerSummary(blockers);

  const approve = useCallback(async () => {
    if (!encounterId || !canApprove) return;
    setBusy('approve');
    setNotice(null);
    try {
      const res = await consultApi.approve(encounterId, { rx, drug_ids: drugIds, overrides });
      setApproved({ version: res.prescription.version, at: res.prescription.approved_at });
      setQueue((q) => q.filter((x) => x.encounter_id !== encounterId));
      onApproved?.(res.prescription);
    } catch (err) {
      if (err instanceof ConsultApiError && err.code === 'APPROVAL_BLOCKED') {
        const fromServer = Array.isArray(err.body.alerts)
          ? (err.body.alerts as SafetyAlert[])
          : alerts;
        setChecked({ rev, alerts: fromServer });
        setNotice('Something still needs your input.');
      } else {
        setNotice('Could not approve. Nothing was saved. Try again.');
      }
    } finally {
      setBusy(null);
    }
  }, [encounterId, canApprove, rx, drugIds, overrides, onApproved, alerts, rev]);

  const saveDraft = async () => {
    if (!encounterId || approved) return;
    setBusy('save');
    try {
      await consultApi.saveDraft(encounterId, { rx, drug_ids: drugIds, overrides: {} });
      setNotice('Draft saved.');
    } catch {
      setNotice('Could not save the draft.');
    } finally {
      setBusy(null);
    }
  };

  // ⌘↵ / Ctrl+↵ approves when allowed.
  const approveRef = useRef(approve);
  approveRef.current = approve;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void approveRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onDraft = useCallback((payload: unknown) => {
    const draft = draftFromSlot(payload);
    if (!draft) {
      setNotice('The scribe draft could not be read. Please type the prescription.');
      return;
    }
    setForm((f) => mergeDraft(f, draft));
    setRev((r) => r + 1);
    setPanel(null);
  }, []);
  const onFallback = useCallback(() => setPanel(null), []);
  const slotProps: ConsultSlotProps | null = encounterId
    ? { encounterId, onDraft, onFallback }
    : null;

  const pick = (id: string) => onNavigate(`/consult/${id}`);
  const readOnly = approved !== null;
  const scribeOn = captureAvailable && view?.scribe.mode === 'ambient';
  const nextWaiting = queue.find((q) => q.encounter_id !== encounterId && q.status === 'waiting');

  return (
    <div className="min-h-screen bg-light-background text-light-on-background font-body flex flex-col">
      <header className="h-[52px] bg-light-surface border-b border-light-outline-variant px-gutter-xl flex items-center justify-between gap-gutter-lg sticky top-0 z-30 print:hidden">
        <div className="flex items-center gap-gutter-lg">
          <div className="flex items-center gap-gutter-sm">
            <div className="w-7 h-7 rounded bg-light-primary text-light-on-primary flex items-center justify-center font-headline text-label-lg">
              {(view?.clinic.name ?? 'C').charAt(0).toUpperCase()}
            </div>
            <span className="font-title text-title-md text-light-on-surface">
              {view?.clinic.name ?? 'Consult'}
            </span>
          </div>
          <QueuePill queue={queue} currentId={encounterId} onPick={pick} />
        </div>
        <div className="flex items-center gap-gutter-md">
          <button
            type="button"
            onClick={() => onNavigate('/patients')}
            className="inline-flex items-center gap-gutter-sm h-9 px-gutter-md rounded bg-light-surface-container-low border border-light-outline-variant text-light-outline hover:border-light-primary font-body text-body-sm"
          >
            <Search className="w-4 h-4" aria-hidden="true" />
            <span>Search patient...</span>
          </button>
          <div
            className="w-8 h-8 rounded-full bg-light-primary-container text-light-on-primary-container flex items-center justify-center font-label text-label-sm"
            title={view?.doctor.full_name ?? undefined}
          >
            {(view?.doctor.full_name ?? 'Dr')
              .replace(/^dr\.?\s+/i, '')
              .split(/\s+/)
              .map((w) => w.charAt(0))
              .slice(0, 2)
              .join('')
              .toUpperCase()}
          </div>
        </div>
      </header>

      {status.kind === 'loading' ? (
        <main className="flex-1 grid place-items-center" aria-busy="true">
          <p className="font-body text-body-md text-light-on-surface-variant">
            Opening consultation…
          </p>
        </main>
      ) : status.kind === 'error' ? (
        <main className="flex-1 grid place-items-center">
          <div className="flex flex-col items-center gap-gutter-md">
            <p role="alert" className="font-body text-body-md text-light-on-surface">
              {status.message}
            </p>
            {status.signIn ? (
              <button
                type="button"
                className="font-label text-label-lg text-light-primary underline"
                onClick={() => onNavigate('/login')}
              >
                Sign in
              </button>
            ) : null}
          </div>
        </main>
      ) : !encounterId || !view ? (
        <main className="flex-1 grid place-items-center">
          <div className="w-full max-w-md flex flex-col gap-gutter-md">
            <h1 className="font-headline text-title-md text-light-on-surface">Next patient</h1>
            {queue.length === 0 ? (
              <p className="font-body text-body-md text-light-on-surface-variant">
                No one is waiting.
              </p>
            ) : (
              <ul className="bg-light-surface border border-light-outline-variant rounded-lg divide-y divide-light-outline-variant">
                {queue.map((q) => (
                  <li key={q.encounter_id}>
                    <button
                      type="button"
                      onClick={() => pick(q.encounter_id)}
                      className="w-full text-left px-gutter-lg py-gutter-md flex items-center justify-between hover:bg-light-surface-container font-body text-body-md"
                    >
                      <span>
                        <span className="font-mono text-mono-sm text-light-outline tabular-nums mr-gutter-sm">
                          #{q.token_number}
                        </span>
                        {q.full_name}
                      </span>
                      <span className="font-mono text-mono-sm text-light-outline tabular-nums">
                        {waitMinutes(q.created_at)}m
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </main>
      ) : (
        <main className="flex-1 grid grid-cols-1 lg:grid-cols-[55fr_45fr] min-h-0">
          <section
            aria-label="Consultation notes and prescription"
            className="bg-light-background flex flex-col justify-between min-w-0 border-r border-light-outline-variant"
          >
            <div className="p-gutter-xl flex flex-col gap-gutter-xl max-w-3xl w-full mx-auto">
              <div className="flex items-center justify-between gap-gutter-sm pb-gutter-md border-b border-light-outline-variant">
                <div className="flex items-center gap-gutter-sm min-w-0 flex-wrap">
                  <h1 className="font-headline text-title-md text-light-on-surface whitespace-nowrap">
                    {patientLine(view.patient)}
                  </h1>
                  {view.patient.allergies.map((a) => (
                    <span
                      key={a.substance}
                      data-testid="allergy-pill"
                      className="px-gutter-sm py-gutter-xs rounded-full bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm whitespace-nowrap"
                    >
                      {a.substance}
                    </span>
                  ))}
                  {vitalsLine(view) ? (
                    <span className="font-body text-body-sm text-light-on-surface-variant tabular-nums whitespace-nowrap">
                      {vitalsLine(view)}
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-gutter-xs relative shrink-0">
                  {scribeOn && !readOnly ? (
                    <button
                      type="button"
                      onClick={() => setPanel((p) => (p === 'capture' ? null : 'capture'))}
                      className="inline-flex items-center gap-gutter-xs min-h-[40px] px-gutter-md rounded-full bg-ai-indigo text-light-on-secondary font-label text-label-sm hover:opacity-95 transition-opacity duration-state-change"
                    >
                      <span className="w-2 h-2 rounded-full bg-light-on-secondary" />
                      <span>Start Recording</span>
                    </button>
                  ) : null}
                  {dictateAvailable && !readOnly ? (
                    <button
                      type="button"
                      title="Quick Dictate"
                      aria-label="Quick Dictate"
                      onClick={() => setPanel((p) => (p === 'dictate' ? null : 'dictate'))}
                      className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-full border border-light-outline-variant bg-light-surface text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container"
                    >
                      <Mic className="w-[18px] h-[18px]" aria-hidden="true" />
                    </button>
                  ) : null}
                  <div className="relative">
                    <button
                      type="button"
                      title="More actions"
                      aria-label="More actions"
                      onClick={() => setMoreOpen((o) => !o)}
                      className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-full border border-light-outline-variant bg-light-surface text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container"
                    >
                      <MoreHorizontal className="w-[18px] h-[18px]" aria-hidden="true" />
                    </button>
                    <Popover
                      open={moreOpen}
                      onClose={() => setMoreOpen(false)}
                      label="More actions"
                      className="left-auto right-0 w-48 top-12"
                    >
                      {/* Repeat Last Rx and Templates land with T-023 / the templates dock. */}
                      <button
                        type="button"
                        disabled
                        className="text-left px-gutter-sm py-gutter-xs rounded font-body text-body-sm text-light-outline"
                      >
                        Repeat Last Rx
                      </button>
                      <button
                        type="button"
                        disabled
                        className="text-left px-gutter-sm py-gutter-xs rounded font-body text-body-sm text-light-outline"
                      >
                        Apply Template
                      </button>
                    </Popover>
                  </div>
                </div>
              </div>

              {slotProps && panel === 'capture' ? (
                <DockSlot name="consult.capture" props={slotProps} />
              ) : null}
              {slotProps && panel === 'dictate' ? (
                <DockSlot name="consult.dictate" props={slotProps} />
              ) : null}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-lg">
                <label className="bg-light-surface border border-light-outline-variant focus-within:border-light-primary rounded-lg p-gutter-md flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Complaints
                  </span>
                  <input
                    type="text"
                    value={form.complaints}
                    readOnly={readOnly}
                    placeholder="Fever, dry cough x 3 days"
                    onChange={(e) => edit({ complaints: e.target.value })}
                    className="w-full border-0 p-0 focus:ring-0 font-body text-body-md text-light-on-surface placeholder:text-light-outline bg-transparent"
                  />
                </label>
                <label className="bg-light-surface border border-light-outline-variant focus-within:border-light-primary rounded-lg p-gutter-md flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant flex justify-between">
                    <span>Diagnosis</span>
                    <select
                      aria-label="Diagnosis certainty"
                      disabled={readOnly}
                      value={form.certainty ?? ''}
                      onChange={(e) =>
                        edit({
                          certainty:
                            e.target.value === ''
                              ? null
                              : (e.target.value as 'provisional' | 'confirmed'),
                        })
                      }
                      className="border-0 p-0 pr-gutter-lg bg-transparent font-label text-label-sm text-light-on-surface-variant focus:ring-0"
                    >
                      <option value="">—</option>
                      <option value="provisional">Provisional</option>
                      <option value="confirmed">Confirmed</option>
                    </select>
                  </span>
                  <input
                    type="text"
                    value={form.diagnosis}
                    readOnly={readOnly}
                    placeholder="Diagnosis"
                    onChange={(e) => edit({ diagnosis: e.target.value })}
                    className="w-full border-0 p-0 focus:ring-0 font-body text-body-md text-light-on-surface placeholder:text-light-outline bg-transparent"
                  />
                </label>
              </div>

              <MedicineTable
                rows={form.rows}
                rx={rx}
                alerts={fresh ? alerts : (checked?.alerts ?? [])}
                overrides={overrides}
                readOnly={readOnly}
                onChange={(rows) => edit({ rows })}
                onOverride={(key, reason) =>
                  setOverrides((o) => {
                    const rest = Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
                    return reason ? { ...rest, [key]: reason } : rest;
                  })
                }
                searchDrugs={consultApi.drugs}
              />

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-lg">
                <label className="bg-light-surface border border-light-outline-variant focus-within:border-light-primary rounded-lg p-gutter-md flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Tests
                  </span>
                  <input
                    type="text"
                    value={form.tests}
                    readOnly={readOnly}
                    onChange={(e) => edit({ tests: e.target.value })}
                    className="w-full border-0 p-0 focus:ring-0 font-body text-body-sm text-light-on-surface bg-transparent"
                  />
                </label>
                <label className="bg-light-surface border border-light-outline-variant focus-within:border-light-primary rounded-lg p-gutter-md flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Advice
                  </span>
                  <input
                    type="text"
                    value={form.advice}
                    readOnly={readOnly}
                    onChange={(e) => edit({ advice: e.target.value })}
                    className="w-full border-0 p-0 focus:ring-0 font-body text-body-sm text-light-on-surface bg-transparent"
                  />
                </label>
                <label className="bg-light-surface border border-light-outline-variant focus-within:border-light-primary rounded-lg p-gutter-md flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Follow-Up
                  </span>
                  <select
                    aria-label="Follow-up"
                    disabled={readOnly}
                    value={form.followUpDays ?? ''}
                    onChange={(e) =>
                      edit({ followUpDays: e.target.value === '' ? null : Number(e.target.value) })
                    }
                    className="w-full border-0 p-0 focus:ring-0 font-body text-body-sm text-light-on-surface bg-transparent"
                  >
                    <option value="">None</option>
                    {[
                      ...new Set([
                        ...FOLLOW_UP_OPTIONS,
                        ...(form.followUpDays ? [form.followUpDays] : []),
                      ]),
                    ]
                      .sort((a, b) => a - b)
                      .map((d) => (
                        <option key={d} value={d}>
                          After {d} days
                        </option>
                      ))}
                  </select>
                </label>
              </div>
            </div>

            <footer className="bg-light-surface border-t border-light-outline-variant px-gutter-xl py-gutter-md flex items-center justify-between gap-gutter-lg sticky bottom-0 z-20 print:hidden">
              <div className="flex items-center gap-gutter-lg min-w-0">
                <span
                  data-testid="approve-status"
                  role="status"
                  className={cn(
                    'font-body text-body-sm truncate',
                    !approved && fresh && blockers.length > 0
                      ? 'text-on-safety-red-bg'
                      : 'text-light-on-surface-variant',
                  )}
                >
                  {notice ?? footerText}
                </span>
                {readOnly ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setApproved(null);
                        setRev((r) => r + 1);
                      }}
                      className="font-label text-label-lg text-light-on-surface-variant hover:text-light-on-surface"
                    >
                      Make changes
                    </button>
                    {nextWaiting ? (
                      <button
                        type="button"
                        onClick={() => pick(nextWaiting.encounter_id)}
                        className="font-label text-label-lg text-light-primary hover:underline"
                      >
                        Next patient
                      </button>
                    ) : null}
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void saveDraft()}
                    className="font-label text-label-lg text-light-on-surface-variant hover:text-light-on-surface"
                  >
                    Save draft
                  </button>
                )}
              </div>
              {readOnly ? null : (
                <button
                  type="button"
                  disabled={!canApprove}
                  aria-keyshortcuts="Meta+Enter Control+Enter"
                  title="⌘↵"
                  onClick={() => void approve()}
                  className="inline-flex items-center justify-center min-h-[44px] px-gutter-xl py-gutter-sm rounded bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg transition-colors duration-state-change disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-light-primary"
                >
                  {busy === 'approve' ? 'Approving…' : 'Approve, Print & Send'}
                </button>
              )}
            </footer>
          </section>

          <aside
            aria-label="Live prescription preview"
            className="bg-light-surface-container p-gutter-xl flex flex-col gap-gutter-lg overflow-y-auto"
          >
            <div className="max-w-xl w-full mx-auto flex items-center justify-between">
              <span className="font-label text-label-lg text-light-on-surface-variant">
                Prescription Preview
              </span>
              <select
                aria-label="Prescription language"
                defaultValue="en"
                className="h-8 pl-gutter-sm pr-gutter-xl rounded border border-light-outline-variant bg-light-surface font-label text-label-sm text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
              >
                <option value="en">English</option>
                <option value="hi" disabled>
                  Hindi
                </option>
              </select>
            </div>
            <RxPaper view={view} rx={rx} {...(today ? { today } : {})} />
          </aside>
        </main>
      )}
    </div>
  );
}
