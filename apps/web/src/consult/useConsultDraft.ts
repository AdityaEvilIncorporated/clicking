import type { SafetyAlert } from '@clinic-os/safety';
import {
  RxDraftSchema,
  type RxDraft,
  type RxDraftDrug,
  type SwitchableCheck,
} from '@clinic-os/schemas';
import { ScribeDraftSchema, type ScribeDraft } from '@clinic-os/scribe';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  addToScribeDraft,
  approveConsultRx,
  checkConsultSafety,
  ConsultApiError,
  findUnconfirmedUngrounded,
  patchConsultVitals,
  type ConsultApproveResponseDto,
  type ConsultWorkspaceDto,
} from '../lib/consult-api';
import { blockedReason, unansweredAlerts } from './blocked';
import { draftKeeper } from './draft-keeper';
import { readVitalsForm, type VitalsForm } from './format';
import type { ConsultTemplate } from './presets';
import { fetchRepeatFromDock, repeatFrom, type RepeatedRx } from './repeat';

const NONE: ReadonlySet<number> = new Set<number>();
const NOTE_MS = 3_200;

/** The server's own sentence when it sent one; a lost connection has none worth showing. */
const problem = (err: unknown, fallback: string): string =>
  err instanceof ConsultApiError ? err.message : `${fallback} Check the internet and try again.`;

/** Indexes after the medicine at `gone` is removed. */
function withoutIndex(set: ReadonlySet<number>, gone: number): ReadonlySet<number> {
  return new Set([...set].filter((i) => i !== gone).map((i) => (i > gone ? i - 1 : i)));
}

/**
 * One patient's consultation: the working prescription, its safety warnings and the actions on it.
 *
 * It lives in a component keyed on the visit, so opening another patient throws all of this state
 * away. A reply that arrives late for the first patient has nothing left to write to; `alive` also
 * stops it from starting new requests.
 */
export function useConsultDraft(
  initial: ConsultWorkspaceDto,
  opts: { canRepeatFromDock: boolean; onApproved: () => void },
) {
  const encounterId = initial.encounter.id;
  const [workspace, setWorkspace] = useState(initial);
  // Work on this visit that could not be saved the last time it was open comes back first.
  const [savedToConfirm] = useState<ReadonlySet<number>>(
    () => new Set(initial.prescription.doses_to_confirm),
  );
  const [unsaved] = useState(() =>
    draftKeeper.open(encounterId, {
      rx: initial.prescription.structured_rx,
      toConfirm: savedToConfirm,
    }),
  );
  const [rx, setRxState] = useState<RxDraft>(unsaved?.rx ?? initial.prescription.structured_rx);
  const [aiDraft, setAiDraft] = useState<ScribeDraft | null>(
    unsaved ? unsaved.ai : initial.prescription.ai_draft_rx,
  );
  const [alerts, setAlerts] = useState<SafetyAlert[]>(initial.safety_alerts);
  const [checksOff, setChecksOff] = useState<readonly SwitchableCheck[]>(initial.checks_off ?? []);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [kept, setKept] = useState<ReadonlySet<number>>(NONE);
  const [repeated, setRepeated] = useState<ReadonlySet<number>>(
    unsaved?.toConfirm ?? savedToConfirm,
  );
  const [approved, setApproved] = useState<ConsultApproveResponseDto | null>(null);
  /** Goes up when the whole draft is replaced, so typed text can follow it. */
  const [draftSerial, setDraftSerial] = useState(0);
  const [settling, setSettling] = useState(0);
  const [saving, setSaving] = useState(false);
  const [approving, setApproving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const alive = useRef(true);
  const rxRef = useRef(rx);
  useLayoutEffect(() => {
    rxRef.current = rx;
  }, [rx]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);

  /** Warnings count only for the medicines they were worked out for; newer ones get their own check. */
  const showAlerts = useCallback((meds: readonly RxDraftDrug[], next: SafetyAlert[]) => {
    if (rxRef.current.medications === meds) setAlerts(next);
  }, []);

  const recheck = useCallback(
    async (failed: string) => {
      const sent = rxRef.current;
      try {
        const res = await checkConsultSafety(encounterId, sent);
        if (!alive.current) return false;
        setChecksOff(res.checks_off ?? []);
        showAlerts(sent.medications, res.alerts);
        return true;
      } catch {
        if (alive.current && rxRef.current.medications === sent.medications) setError(failed);
        return false;
      }
    },
    [encounterId, showAlerts],
  );

  // Safety check shortly after the medicines change. Typing in other fields must not cancel it.
  const medsSignature = useMemo(() => JSON.stringify(rx.medications), [rx.medications]);
  const checkedMeds = useRef(JSON.stringify(initial.prescription.structured_rx.medications));
  useEffect(() => {
    if (checkedMeds.current === medsSignature) return;
    const timer = window.setTimeout(() => {
      checkedMeds.current = medsSignature;
      void recheck('The safety check did not run. It runs again when you approve.');
    }, 200);
    return () => window.clearTimeout(timer);
  }, [medsSignature, recheck]);

  // Every change is kept as the draft by itself, so leaving the page loses nothing.
  const opened = useRef({ rx, repeated });
  useEffect(() => {
    if (opened.current.rx === rx && opened.current.repeated === repeated) return;
    draftKeeper.keep(encounterId, { rx, ai: aiDraft, toConfirm: repeated });
  }, [encounterId, rx, aiDraft, repeated]);
  useEffect(() => () => draftKeeper.flush(encounterId), [encounterId]);
  const saveState = useSyncExternalStore(
    draftKeeper.subscribe,
    () => draftKeeper.state(encounterId),
    () => 'none' as const,
  );
  /** The message about a failed save, which is over once a later try works. */
  const saveError = useRef<string | null>(null);
  const showSaveError = useCallback((text: string) => {
    saveError.current = text;
    setError(text);
  }, []);
  useEffect(() => {
    if (saveState === 'saved') setError((now) => (now === saveError.current ? null : now));
  }, [saveState]);

  /** Any edit makes this a new version: the approved one stays as it was. */
  const editRx = useCallback((change: (prev: RxDraft) => RxDraft) => {
    setApproved(null);
    setRxState(change);
  }, []);

  const applyDraft = useCallback(
    async (
      nextRx: RxDraft,
      nextAi: ScribeDraft | null,
      message: string,
      confirmDoses: ReadonlySet<number> = NONE,
    ) => {
      setRxState(nextRx);
      setAiDraft(nextAi);
      setApproved(null);
      setKept(NONE);
      setRepeated(confirmDoses);
      setReasons({});
      setDraftSerial((n) => n + 1);
      setNote(message);
      setSettling((n) => n + 1);
      try {
        const saved = await draftKeeper.saveNow(encounterId, {
          rx: nextRx,
          ai: nextAi,
          toConfirm: confirmDoses,
        });
        showAlerts(nextRx.medications, saved.safety_alerts);
      } catch {
        // Not saved, so say so; the warnings still have to be right.
        if (!alive.current) return;
        const checked = await checkConsultSafety(encounterId, nextRx).catch(() => null);
        if (checked) showAlerts(nextRx.medications, checked.alerts);
        showSaveError('The draft was not saved. Press Save draft to try again.');
      } finally {
        setSettling((n) => n - 1);
      }
    },
    [encounterId, showAlerts, showSaveError],
  );

  /** A finished visit recording replaces the draft. */
  const onScribeDraft = useCallback(
    (raw: unknown) => {
      const scribe = ScribeDraftSchema.safeParse(raw);
      if (scribe.success) {
        void applyDraft(scribe.data.rx, scribe.data, 'Prescription written. Check it.');
        return;
      }
      const plain = RxDraftSchema.safeParse(raw);
      if (plain.success) void applyDraft(plain.data, null, 'Prescription written. Check it.');
    },
    [applyDraft],
  );

  /** A dictated clip was merged into the draft. Doses copied earlier still need confirming. */
  const onDictated = useCallback(
    (ev: { draft: ScribeDraft; mergedRx: RxDraft }) => {
      const merged = RxDraftSchema.safeParse(ev.mergedRx);
      if (!merged.success) return;
      const scribe = ScribeDraftSchema.safeParse(ev.draft);
      void applyDraft(
        merged.data,
        scribe.success ? addToScribeDraft(aiDraft, scribe.data) : aiDraft,
        'Dictation added',
        repeated,
      );
    },
    [aiDraft, applyDraft, repeated],
  );

  const applyRepeat = (r: RepeatedRx) =>
    applyDraft(
      r.rx,
      null,
      r.confirm.size > 0
        ? 'Last prescription copied. Confirm each dose.'
        : 'Last prescription copied',
      r.confirm,
    );

  const repeatLast = async () => {
    const fromDock = opts.canRepeatFromDock ? await fetchRepeatFromDock(encounterId) : null;
    if (!alive.current) return;
    const past = workspace.history[0]?.structured_rx;
    const next = fromDock ?? (past ? repeatFrom(past) : null);
    if (next) await applyRepeat(next);
    else setNote('No earlier prescription found');
  };

  const applyTemplate = (tpl: ConsultTemplate) => {
    const orKeep = <T>(own: T[], theirs: T[] | undefined): T[] =>
      own.length > 0 || !theirs ? own : theirs;
    void applyDraft(
      {
        ...rx,
        chief_complaints: orKeep(rx.chief_complaints, tpl.rx.chief_complaints),
        diagnosis: orKeep(rx.diagnosis, tpl.rx.diagnosis),
        advice: orKeep(rx.advice, tpl.rx.advice),
        follow_up: tpl.rx.follow_up ?? rx.follow_up,
        // Added at the end, so doses copied earlier keep their place and still need confirming.
        medications: [...rx.medications, ...(tpl.rx.medications ?? [])],
      },
      aiDraft,
      `Template added: ${tpl.label}`,
      repeated,
    );
  };

  const changeMedicines = (next: RxDraftDrug[]) => {
    // A changed dose needs a new look at the daily maximum.
    setReasons((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([k]) => !k.startsWith('MAX_DAILY_DOSE:'))),
    );
    editRx((prev) => ({ ...prev, medications: next }));
  };

  const removeMedicine = (index: number) => {
    setReasons({});
    editRx((prev) => ({ ...prev, medications: prev.medications.filter((_, i) => i !== index) }));
    setKept((prev) => withoutIndex(prev, index));
    setRepeated((prev) => (prev.size > 0 ? withoutIndex(prev, index) : prev));
  };

  const saveDraft = async () => {
    setSaving(true);
    setError(null);
    try {
      const saved = await draftKeeper.saveNow(encounterId, {
        rx,
        ai: aiDraft,
        toConfirm: repeated,
      });
      showAlerts(rx.medications, saved.safety_alerts);
      setNote('Draft saved');
    } catch (err) {
      showSaveError(problem(err, 'The draft was not saved.'));
    } finally {
      setSaving(false);
    }
  };

  const ungrounded = useMemo(
    () => findUnconfirmedUngrounded(aiDraft, rx, kept),
    [aiDraft, rx, kept],
  );
  const unanswered = useMemo(() => unansweredAlerts(alerts, reasons), [alerts, reasons]);
  const blocked = useMemo(
    () =>
      blockedReason(rx, {
        ungrounded: ungrounded.length,
        repeated: repeated.size,
        alerts: unanswered,
        missingAllowed: checksOff.includes('missing_dose'),
      }),
    [rx, ungrounded.length, repeated.size, unanswered, checksOff],
  );

  const { onApproved } = opts;
  const approve = useCallback(async () => {
    setApproving(true);
    setError(null);
    try {
      const res = await draftKeeper.approve(encounterId, rx, () =>
        approveConsultRx(encounterId, {
          rx,
          ai_draft: aiDraft,
          overrides: reasons,
          confirmed_ungrounded_indexes: [...kept],
        }),
      );
      onApproved();
      setNote(null);
      if (rxRef.current === rx) {
        setApproved(res);
        setAlerts(res.safety_alerts);
      } else {
        setError(
          `Version ${res.prescription.version} was approved without your last change. Approve again to include it.`,
        );
      }
    } catch (err) {
      // The check for a missing dose was switched on again while this page was open.
      if (err instanceof ConsultApiError && err.code === 'INCOMPLETE_RX') {
        setChecksOff((now) => now.filter((check) => check !== 'missing_dose'));
      }
      if (err instanceof ConsultApiError && Array.isArray(err.payload.safety_alerts)) {
        showAlerts(rx.medications, err.payload.safety_alerts as SafetyAlert[]);
      }
      if (
        err instanceof ConsultApiError &&
        err.code === 'COPIED_DOSE_UNCONFIRMED' &&
        rxRef.current === rx
      ) {
        // Copied on another computer or in another tab: show here which doses are still open.
        setRepeated(new Set(err.payload.unconfirmed_indexes as number[]));
      }
      setError(problem(err, 'The prescription was not approved.'));
    } finally {
      setApproving(false);
    }
  }, [encounterId, rx, aiDraft, reasons, kept, onApproved, showAlerts]);

  const showWeight = (weightKg: number) =>
    setWorkspace((prev) => ({
      ...prev,
      encounter: { ...prev.encounter, vitals: { ...prev.encounter.vitals, weight_kg: weightKg } },
      patient: { ...prev.patient, weight_kg: weightKg },
    }));

  /** Resolves true once the vitals are saved. */
  const saveVitals = async (form: VitalsForm, shown: VitalsForm): Promise<boolean> => {
    const { vitals: sent, problems } = readVitalsForm(form, shown);
    if (problems.length > 0) {
      setError(`The vitals were not saved. ${problems.join(' ')}`);
      return false;
    }
    setError(null);
    if (Object.keys(sent).length === 0) return true;
    try {
      const { vitals, unread } = await patchConsultVitals(encounterId, sent);
      if (!alive.current) return false;
      setWorkspace((prev) => ({
        ...prev,
        encounter: { ...prev.encounter, vitals, vitals_unread: unread },
        patient: {
          ...prev.patient,
          weight_kg: sent.weight_kg === undefined ? prev.patient.weight_kg : sent.weight_kg,
        },
      }));
    } catch (err) {
      setError(problem(err, 'The vitals were not saved.'));
      return false;
    }
    if (await recheck('Vitals saved, but the safety check could not be refreshed.')) {
      setNote('Vitals saved');
    }
    return true;
  };

  /** A dock saved a new weight: the vitals form and the dose checks must use it too. */
  const onWeightSynced = (weightKg: number) => {
    if (!alive.current) return;
    showWeight(weightKg);
    void recheck('Weight saved, but the safety check could not be refreshed.');
  };

  return {
    workspace,
    rx,
    aiDraft,
    alerts,
    checksOff,
    reasons,
    ungrounded,
    repeated,
    approved,
    draftSerial,
    settling: settling > 0,
    saving,
    saveState,
    approving,
    blocked,
    error,
    note,
    editRx,
    changeMedicines,
    removeMedicine,
    onScribeDraft,
    onDictated,
    repeatLast,
    repeatPast: (past: RxDraft) => void applyRepeat(repeatFrom(past)),
    applyTemplate,
    saveDraft,
    approve,
    saveVitals,
    onWeightSynced,
    dismissError: () => setError(null),
    notify: setNote,
    keepMedicine: (index: number) => setKept((prev) => new Set(prev).add(index)),
    confirmDose: (index: number) =>
      setRepeated((prev) =>
        prev.has(index) ? new Set([...prev].filter((i) => i !== index)) : prev,
      ),
    setReason: (key: string, reason: string) => setReasons((prev) => ({ ...prev, [key]: reason })),
    clearReason: (key: string) =>
      setReasons((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== key))),
  };
}

export type ConsultDraft = ReturnType<typeof useConsultDraft>;
