import { DockProvider, DockSlot } from '@clinic-os/dock-sdk/react';
import {
  ApprovableRxSchema,
  missingForApproval,
  RxDraftSchema,
  type RxDraft,
  type Sex,
} from '@clinic-os/schemas';
import { ScribeDraftSchema, type ScribeDraft } from '@clinic-os/scribe';
import {
  ApproveActionButton,
  ClinicalToast,
  ConsultExtractingSkeleton,
  cn,
  type ApproveButtonState,
} from '@clinic-os/ui';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  MoreHorizontal,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ClinicChrome } from '../components/ClinicChrome';
import { ConsultMedicationsTable } from '../components/consult/ConsultMedicationsTable';
import {
  ConsultPrescriptionPreview,
  type PreviewLanguage,
} from '../components/consult/ConsultPrescriptionPreview';
import { ConsultPrintShareBar } from '../components/consult/ConsultPrintShareBar';
import { devEnabledDocks } from '../dev-docks';
import { webDocks } from '../docks.gen';
import { fetchEnabledDocks } from '../lib/clinic-api';
import {
  approveConsultRx,
  checkConsultSafety,
  ConsultApiError,
  emptyRxDraft,
  fetchConsultQueue,
  fetchConsultWorkspace,
  findUnconfirmedUngrounded,
  patchConsultVitals,
  safetyAlertKey,
  saveConsultDraft,
  type ConsultApproveResponseDto,
  type ConsultQueueItemDto,
  type ConsultWorkspaceDto,
} from '../lib/consult-api';

type FollowUpValue = NonNullable<RxDraft['follow_up']>;

export interface ConsultPageProps {
  encounterId?: string | null;
  onNavigate?: (path: string) => void;
  enabledDocks?: readonly string[];
  /** Optional preloaded state for isolated SSR / unit tests. */
  initialWorkspace?: ConsultWorkspaceDto | null;
  initialQueue?: ConsultQueueItemDto[];
}

const COMPLAINT_SUGGESTIONS = [
  'Fever',
  'Dry cough',
  'Body ache',
  'Cold',
  'Sore throat',
  'Headache',
] as const;

const FOLLOW_UP_PRESETS: readonly { label: string; value: FollowUpValue }[] = [
  { label: 'After 3 days', value: { after_days: 3, condition: null, source_quote: null } },
  { label: 'After 5 days', value: { after_days: 5, condition: null, source_quote: null } },
  { label: 'After 7 days', value: { after_days: 7, condition: null, source_quote: null } },
  {
    label: 'If symptoms persist',
    value: { after_days: null, condition: 'if symptoms persist', source_quote: null },
  },
];

interface ConsultTemplate {
  id: string;
  label: string;
  rx: Partial<RxDraft>;
}

const CONSULT_TEMPLATES: readonly ConsultTemplate[] = [
  {
    id: 'viral-fever',
    label: 'Acute Viral Fever',
    rx: {
      chief_complaints: [
        { text: 'Fever, body ache x 3 days', source_quote: null, confidence: null },
      ],
      diagnosis: [
        {
          text: 'Acute Viral Fever',
          certainty: 'provisional',
          source_quote: null,
          confidence: null,
        },
      ],
      advice: [{ text: 'Steam inhalation, stay hydrated', source_quote: null }],
      follow_up: { after_days: 3, condition: null, source_quote: null },
      medications: [
        {
          brand: 'Dolo 650 Tab',
          generic_salt: 'Paracetamol 650 mg',
          dose: '1 tablet',
          frequency: '1-1-1',
          duration: { value: 3, unit: 'days' },
          route: 'oral',
          instructions: 'after food',
          source_quote: null,
          confidence: null,
        },
      ],
    },
  },
  {
    id: 'urti',
    label: 'Upper Respiratory Tract Infection',
    rx: {
      chief_complaints: [
        { text: 'Cold, sore throat, cough', source_quote: null, confidence: null },
      ],
      diagnosis: [
        { text: 'Acute URTI', certainty: 'provisional', source_quote: null, confidence: null },
      ],
      advice: [{ text: 'Warm saline gargles twice daily', source_quote: null }],
      follow_up: { after_days: 5, condition: null, source_quote: null },
      medications: [
        {
          brand: 'Montair LC Tab',
          generic_salt: 'Montelukast 10 mg + Levocetirizine 5 mg',
          dose: '1 tablet',
          frequency: '0-0-1',
          duration: { value: 5, unit: 'days' },
          route: 'oral',
          instructions: 'after food',
          source_quote: null,
          confidence: null,
        },
      ],
    },
  },
  {
    id: 'gastritis',
    label: 'Acute Gastritis',
    rx: {
      chief_complaints: [
        { text: 'Epigastric burning, nausea', source_quote: null, confidence: null },
      ],
      diagnosis: [
        { text: 'Acute Gastritis', certainty: 'provisional', source_quote: null, confidence: null },
      ],
      advice: [{ text: 'Avoid spicy/oily food, small meals', source_quote: null }],
      follow_up: { after_days: 5, condition: null, source_quote: null },
      medications: [
        {
          brand: 'Pan 40 Tab',
          generic_salt: 'Pantoprazole 40 mg',
          dose: '1 tablet',
          frequency: '1-0-0',
          duration: { value: 7, unit: 'days' },
          route: 'oral',
          instructions: 'before food',
          source_quote: null,
          confidence: null,
        },
      ],
    },
  },
];

function formatAgeSex(age: number | null, sex: Sex | null): string {
  const s = sex === 'male' ? 'M' : sex === 'female' ? 'F' : sex === 'other' ? 'O' : '';
  if (age !== null && s) return `${age}${s}`;
  if (age !== null) return `${age}y`;
  return s;
}

function formatVitalsLine(vitals: Record<string, string | number | undefined>): string {
  const parts: string[] = [];
  if (typeof vitals.bp === 'string' && vitals.bp.trim()) parts.push(`BP ${vitals.bp.trim()}`);
  if (typeof vitals.temp_f === 'number') parts.push(`${vitals.temp_f}°F`);
  if (typeof vitals.weight_kg === 'number') parts.push(`${vitals.weight_kg}kg`);
  if (typeof vitals.pulse === 'number') parts.push(`${vitals.pulse} bpm`);
  if (typeof vitals.spo2 === 'number') parts.push(`SpO2 ${vitals.spo2}%`);
  return parts.join(' · ');
}

function formatFollowUpInput(followUp: RxDraft['follow_up']): string {
  if (!followUp) return '';
  if (followUp.after_days !== null && followUp.condition) {
    return `After ${followUp.after_days} days (${followUp.condition})`;
  }
  if (followUp.after_days !== null) {
    return `After ${followUp.after_days} ${followUp.after_days === 1 ? 'day' : 'days'}`;
  }
  return followUp.condition ?? '';
}

function parseFollowUpInput(raw: string): RxDraft['follow_up'] {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const m =
    /(?:after\s+)?(\d{1,3})\s*(day|days|week|weeks|month|months)\b(?:\s*\(([^)]+)\))?/i.exec(
      trimmed,
    );
  if (m?.[1]) {
    const n = Number(m[1]);
    const unit = (m[2] ?? 'days').toLowerCase();
    const mult = unit.startsWith('week') ? 7 : unit.startsWith('month') ? 30 : 1;
    const afterDays = Math.min(365, Math.max(1, n * mult));
    const cond = m[3]?.trim() || null;
    return { after_days: afterDays, condition: cond, source_quote: null };
  }
  return { after_days: null, condition: trimmed, source_quote: null };
}

function initialsOf(name: string): string {
  const parts = name
    .replace(/^dr\.?\s+/i, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'DR';
  if (parts.length === 1) return (parts[0] ?? 'DR').slice(0, 2).toUpperCase();
  return `${parts[0]?.[0] ?? ''}${parts[parts.length - 1]?.[0] ?? ''}`.toUpperCase();
}

function computeBlockedReason(
  rx: RxDraft,
  unconfirmedCount: number,
  missingOverrideAlerts: readonly { code: string }[],
  unconfirmedRepeatedCount = 0,
): string | null {
  const parts: string[] = [];
  const missing = missingForApproval(rx);
  if (missing.length > 0) {
    const first = missing[0];
    if (missing.length === 1 && first) {
      const label =
        first.field === 'generic_salt'
          ? 'missing salt'
          : first.field === 'duration'
            ? 'missing days'
            : `missing ${first.field}`;
      parts.push(`1 ${label}`);
    } else if (first && missing.every((m) => m.field === first.field)) {
      const label =
        first.field === 'generic_salt'
          ? 'missing salts'
          : first.field === 'duration'
            ? 'missing days'
            : `missing ${first.field}s`;
      parts.push(`${missing.length} ${label}`);
    } else {
      parts.push(`${missing.length} missing fields`);
    }
  }

  if (unconfirmedRepeatedCount > 0) {
    parts.push(
      `${unconfirmedRepeatedCount} repeated ${unconfirmedRepeatedCount === 1 ? 'dose' : 'doses'} to confirm`,
    );
  }

  if (unconfirmedCount > 0) {
    parts.push(
      `${unconfirmedCount} unconfirmed ${unconfirmedCount === 1 ? 'medicine' : 'medicines'}`,
    );
  }

  if (missingOverrideAlerts.length > 0) {
    const allergyCount = missingOverrideAlerts.filter((a) => a.code === 'ALLERGY').length;
    const otherCount = missingOverrideAlerts.length - allergyCount;
    if (allergyCount > 0) {
      parts.push(`${allergyCount} allergy ${allergyCount === 1 ? 'alert' : 'alerts'}`);
    }
    if (otherCount > 0) {
      parts.push(`${otherCount} safety ${otherCount === 1 ? 'override' : 'overrides'}`);
    }
  }

  if (parts.length > 0) return parts.join(' · ');
  if (!ApprovableRxSchema.safeParse(rx).success) return 'Complete prescription to approve';
  return null;
}

export function ConsultPage({
  encounterId,
  onNavigate,
  enabledDocks,
  initialWorkspace,
  initialQueue,
}: ConsultPageProps) {
  const hasInitial = initialWorkspace !== undefined;
  const devDocks = devEnabledDocks();
  const [liveDocks, setLiveDocks] = useState<string[] | null>(
    enabledDocks ? [...enabledDocks] : devDocks.length > 0 ? [...devDocks] : null,
  );

  const [queue, setQueue] = useState<ConsultQueueItemDto[]>(initialQueue ?? []);
  const [workspace, setWorkspace] = useState<ConsultWorkspaceDto | null>(initialWorkspace ?? null);
  const [loading, setLoading] = useState<boolean>(!hasInitial);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );

  // Editable draft & clinical review state
  const [rx, setRx] = useState<RxDraft>(
    initialWorkspace?.prescription.structured_rx ?? emptyRxDraft(),
  );
  const [aiDraft, setAiDraft] = useState<ScribeDraft | null>(
    initialWorkspace?.prescription.ai_draft_rx ?? null,
  );
  const [safetyAlerts, setSafetyAlerts] = useState(initialWorkspace?.safety_alerts ?? []);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [confirmedUngrounded, setConfirmedUngrounded] = useState<Set<number>>(() => new Set());
  const [unconfirmedRepeatedDoses, setUnconfirmedRepeatedDoses] = useState<Set<number>>(
    () => new Set(),
  );
  const [savingDraft, setSavingDraft] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approvedInfo, setApprovedInfo] = useState<ConsultApproveResponseDto | null>(null);
  const [previewLanguage, setPreviewLanguage] = useState<PreviewLanguage>('en');
  const [scribeFallbackNote, setScribeFallbackNote] = useState<string | null>(null);

  // Text input shadows (smooth typing without fighting comma parsing)
  const [complaintsText, setComplaintsText] = useState(() =>
    (initialWorkspace?.prescription.structured_rx.chief_complaints ?? [])
      .map((c) => c.text)
      .join(', '),
  );
  const [diagnosisText, setDiagnosisText] = useState(() =>
    (initialWorkspace?.prescription.structured_rx.diagnosis ?? []).map((d) => d.text).join(', '),
  );
  const [diagnosisCertainty, setDiagnosisCertainty] = useState<'provisional' | 'confirmed'>(
    initialWorkspace?.prescription.structured_rx.diagnosis[0]?.certainty ?? 'provisional',
  );
  const [testsText, setTestsText] = useState(() =>
    (initialWorkspace?.prescription.structured_rx.investigations ?? [])
      .map((i) => i.name)
      .join(', '),
  );
  const [adviceText, setAdviceText] = useState(() =>
    (initialWorkspace?.prescription.structured_rx.advice ?? []).map((a) => a.text).join(', '),
  );
  const [followUpText, setFollowUpText] = useState(() =>
    formatFollowUpInput(initialWorkspace?.prescription.structured_rx.follow_up ?? null),
  );

  // Popovers & menus
  const [showQueueMenu, setShowQueueMenu] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  const [showComplaintsSuggest, setShowComplaintsSuggest] = useState(false);
  const [showFollowUpPresets, setShowFollowUpPresets] = useState(false);
  const [showVitalsPopover, setShowVitalsPopover] = useState(false);

  // Vitals editor fields
  const [vitalsBp, setVitalsBp] = useState('');
  const [vitalsTemp, setVitalsTemp] = useState('');
  const [vitalsWeight, setVitalsWeight] = useState('');
  const [vitalsPulse, setVitalsPulse] = useState('');
  const [vitalsSpo2, setVitalsSpo2] = useState('');
  const [savingVitals, setSavingVitals] = useState(false);

  const addMedInputRef = useRef<HTMLInputElement | null>(null);
  const headerControlsRef = useRef<HTMLDivElement | null>(null);
  const queueMenuRef = useRef<HTMLDivElement | null>(null);
  const vitalsPopoverRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (typeof window !== 'undefined') {
      window.setTimeout(() => setToastMsg(null), 3200);
    }
  }, []);

  const syncTextShadowsFromRx = useCallback((nextRx: RxDraft) => {
    setComplaintsText(nextRx.chief_complaints.map((c) => c.text).join(', '));
    setDiagnosisText(nextRx.diagnosis.map((d) => d.text).join(', '));
    setDiagnosisCertainty(nextRx.diagnosis[0]?.certainty ?? 'provisional');
    setTestsText(nextRx.investigations.map((i) => i.name).join(', '));
    setAdviceText(nextRx.advice.map((a) => a.text).join(', '));
    setFollowUpText(formatFollowUpInput(nextRx.follow_up));
  }, []);

  const hydrateWorkspace = useCallback(
    (ws: ConsultWorkspaceDto | null) => {
      setWorkspace(ws);
      setApprovedInfo(null);
      setOverrides({});
      setConfirmedUngrounded(new Set());
      setUnconfirmedRepeatedDoses(new Set());
      setScribeFallbackNote(null);
      if (!ws) {
        const blank = emptyRxDraft();
        setRx(blank);
        setAiDraft(null);
        setSafetyAlerts([]);
        syncTextShadowsFromRx(blank);
        return;
      }
      setRx(ws.prescription.structured_rx);
      setAiDraft(ws.prescription.ai_draft_rx);
      setSafetyAlerts(ws.safety_alerts);
      syncTextShadowsFromRx(ws.prescription.structured_rx);
      setVitalsBp(typeof ws.encounter.vitals.bp === 'string' ? ws.encounter.vitals.bp : '');
      setVitalsTemp(
        typeof ws.encounter.vitals.temp_f === 'number' ? String(ws.encounter.vitals.temp_f) : '',
      );
      setVitalsWeight(
        typeof ws.encounter.vitals.weight_kg === 'number'
          ? String(ws.encounter.vitals.weight_kg)
          : ws.patient.weight_kg !== null
            ? String(ws.patient.weight_kg)
            : '',
      );
      setVitalsPulse(
        typeof ws.encounter.vitals.pulse === 'number' ? String(ws.encounter.vitals.pulse) : '',
      );
      setVitalsSpo2(
        typeof ws.encounter.vitals.spo2 === 'number' ? String(ws.encounter.vitals.spo2) : '',
      );
    },
    [syncTextShadowsFromRx],
  );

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
    const onMouseDown = (e: MouseEvent) => {
      if (!(e.target instanceof Node)) return;
      if (queueMenuRef.current && !queueMenuRef.current.contains(e.target)) {
        setShowQueueMenu(false);
      }
      if (headerControlsRef.current && !headerControlsRef.current.contains(e.target)) {
        setShowMoreMenu(false);
        setShowTemplatePicker(false);
      }
      if (vitalsPopoverRef.current && !vitalsPopoverRef.current.contains(e.target)) {
        setShowVitalsPopover(false);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => window.removeEventListener('mousedown', onMouseDown);
  }, []);

  // Load workspace & queue
  useEffect(() => {
    if (hasInitial) return;
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);
    void (async () => {
      try {
        const [ws, q, docks] = await Promise.all([
          fetchConsultWorkspace(encounterId),
          fetchConsultQueue(),
          enabledDocks === undefined && devDocks.length === 0
            ? fetchEnabledDocks().catch(() => [])
            : Promise.resolve(null),
        ]);
        if (cancelled) return;
        setQueue(q);
        hydrateWorkspace(ws);
        if (docks !== null) setLiveDocks(docks);
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load consultation workspace');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [encounterId, hasInitial, enabledDocks, devDocks.length, hydrateWorkspace]);

  // Debounced live safety re-check whenever medications change
  const activeEncounterId = workspace?.encounter.id ?? null;
  // What is on screen now, for saves that finish after the doctor has opened another patient.
  const currentEncounterIdRef = useRef(activeEncounterId);
  const currentRxRef = useRef(rx);
  useLayoutEffect(() => {
    currentEncounterIdRef.current = activeEncounterId;
    currentRxRef.current = rx;
  }, [activeEncounterId, rx]);
  const medsSignature = useMemo(() => JSON.stringify(rx.medications), [rx.medications]);
  const initialMedsRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeEncounterId || hasInitial) return;
    if (initialMedsRef.current === null) {
      initialMedsRef.current = medsSignature;
      return;
    }
    if (initialMedsRef.current === medsSignature) return;
    initialMedsRef.current = medsSignature;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void checkConsultSafety(activeEncounterId, rx)
        .then((res) => {
          if (!cancelled) setSafetyAlerts(res.alerts);
        })
        .catch(() => undefined);
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeEncounterId, hasInitial, medsSignature, rx]);

  const navigate = useCallback(
    (path: string) => {
      if (onNavigate) {
        onNavigate(path);
        return;
      }
      if (typeof window !== 'undefined') {
        window.history.pushState({}, '', path);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    },
    [onNavigate],
  );

  // Derived blocking checks
  const unconfirmedUngrounded = useMemo(
    () => findUnconfirmedUngrounded(aiDraft, rx, confirmedUngrounded),
    [aiDraft, rx, confirmedUngrounded],
  );

  const missingOverrideAlerts = useMemo(
    () =>
      safetyAlerts.filter(
        (a) => a.severity === 'block' && (overrides[safetyAlertKey(a)] ?? '').trim().length < 3,
      ),
    [safetyAlerts, overrides],
  );

  const blockedReason = useMemo(
    () =>
      computeBlockedReason(
        rx,
        unconfirmedUngrounded.length,
        missingOverrideAlerts,
        unconfirmedRepeatedDoses.size,
      ),
    [rx, unconfirmedUngrounded.length, missingOverrideAlerts, unconfirmedRepeatedDoses.size],
  );

  const approveState: ApproveButtonState = useMemo(() => {
    if (approving) return 'saving';
    if (approvedInfo) return 'approved';
    if (blockedReason) return 'blocked';
    return 'ready';
  }, [approving, approvedInfo, blockedReason]);

  const handleSaveDraft = async () => {
    if (!activeEncounterId) return;
    setSavingDraft(true);
    setErrorMsg(null);
    try {
      const saved = await saveConsultDraft(activeEncounterId, rx, aiDraft);
      setSafetyAlerts(saved.safety_alerts);
      showToast('Draft saved');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save draft');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleApprove = useCallback(async () => {
    if (!activeEncounterId || approveState !== 'ready') return;
    setApproving(true);
    setErrorMsg(null);
    try {
      const res = await approveConsultRx(activeEncounterId, {
        rx,
        ai_draft: aiDraft,
        overrides,
        confirmed_ungrounded_indexes: [...confirmedUngrounded],
      });
      setApprovedInfo(res);
      setSafetyAlerts(res.safety_alerts);
      showToast(`Prescription v${res.prescription.version} approved`);
      void fetchConsultQueue()
        .then(setQueue)
        .catch(() => undefined);
    } catch (err) {
      if (err instanceof ConsultApiError && Array.isArray(err.payload?.safety_alerts)) {
        setSafetyAlerts(err.payload.safety_alerts as ConsultWorkspaceDto['safety_alerts']);
      }
      setErrorMsg(err instanceof Error ? err.message : 'Could not approve prescription');
    } finally {
      setApproving(false);
    }
  }, [activeEncounterId, approveState, rx, aiDraft, overrides, confirmedUngrounded, showToast]);

  // ⌘↵ / Ctrl+Enter approve shortcut + ⌘K search shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && approveState === 'ready') {
        e.preventDefault();
        void handleApprove();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        navigate('/patients');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [approveState, handleApprove, navigate]);

  const applyDraftObject = useCallback(
    async (
      incomingRx: RxDraft,
      incomingAi: ScribeDraft | null,
      toastLabel?: string,
      repeatedConfirmIndexes?: ReadonlySet<number>,
    ) => {
      setRx(incomingRx);
      setAiDraft(incomingAi);
      setApprovedInfo(null);
      setConfirmedUngrounded(new Set());
      setUnconfirmedRepeatedDoses(
        repeatedConfirmIndexes ? new Set(repeatedConfirmIndexes) : new Set(),
      );
      setOverrides({});
      syncTextShadowsFromRx(incomingRx);

      if (activeEncounterId) {
        try {
          const saved = await saveConsultDraft(activeEncounterId, incomingRx, incomingAi);
          setSafetyAlerts(saved.safety_alerts);
        } catch {
          const checked = await checkConsultSafety(activeEncounterId, incomingRx).catch(() => null);
          if (checked) setSafetyAlerts(checked.alerts);
        }
      }
      if (toastLabel) showToast(toastLabel);
    },
    [activeEncounterId, showToast, syncTextShadowsFromRx],
  );

  const handleQuickDictateMerged = useCallback(
    (ev: { draft: ScribeDraft; mergedRx: RxDraft }) => {
      setScribeFallbackNote(null);
      const parsedRx = RxDraftSchema.safeParse(ev.mergedRx);
      const parsedDraft = ScribeDraftSchema.safeParse(ev.draft);
      if (!parsedRx.success) return;
      // Preserve any existing repeated-dose confirmation requirements on earlier rows.
      const nextAi = parsedDraft.success ? parsedDraft.data : aiDraft;
      void applyDraftObject(
        parsedRx.data,
        nextAi,
        'Quick dictation merged into draft',
        unconfirmedRepeatedDoses,
      );
    },
    [aiDraft, applyDraftObject, unconfirmedRepeatedDoses],
  );

  const handleScribeDraft = useCallback(
    (rawDraft: unknown) => {
      setScribeFallbackNote(null);
      const asScribe = ScribeDraftSchema.safeParse(rawDraft);
      if (asScribe.success) {
        void applyDraftObject(asScribe.data.rx, asScribe.data, 'Scribe draft applied');
        return;
      }
      const asRx = RxDraftSchema.safeParse(rawDraft);
      if (asRx.success) {
        void applyDraftObject(asRx.data, null, 'Draft applied from recording');
      }
    },
    [applyDraftObject],
  );

  const handleScribeFallback = useCallback((reason: string) => {
    const msgs: Record<string, string> = {
      mic_denied: 'Microphone blocked — use Quick Dictation or type below.',
      no_mic: 'No microphone detected — type prescription below.',
      unsupported: 'Audio recording unavailable — type prescription below.',
      no_speech: 'No speech detected — try again or type below.',
      extraction_unavailable:
        'Scribe unavailable — audio wiped. Use Quick Dictation or type below.',
      extraction_failed: 'Could not extract recording — audio wiped. Type prescription below.',
    };
    setScribeFallbackNote(msgs[reason] ?? 'Scribe fallback — type prescription below.');
  }, []);

  const handleRepeatLastRx = useCallback(
    async (pastRx?: RxDraft) => {
      setShowMoreMenu(false);
      let repeated: RxDraft | null = null;
      let confirmIndexes: number[] = [];

      // If triggered without a specific history row and quick-dictate dock is enabled, prefer its API.
      const canUseDockApi =
        !pastRx &&
        activeEncounterId !== null &&
        (enabledDocks ?? liveDocks ?? []).includes('quick-dictate');

      if (canUseDockApi) {
        try {
          const res = await globalThis.fetch(
            `/api/d/quick-dictate/encounters/${encodeURIComponent(activeEncounterId)}/repeat-last`,
            { method: 'POST', credentials: 'same-origin' },
          );
          if (res.ok) {
            const body = (await res.json().catch(() => null)) as {
              ok?: boolean;
              draft?: unknown;
              needs_confirm?: unknown;
            } | null;
            const parsed = RxDraftSchema.safeParse(body?.draft);
            if (body?.ok && parsed.success) {
              repeated = parsed.data;
              confirmIndexes = Array.isArray(body.needs_confirm)
                ? body.needs_confirm.filter((i): i is number => typeof i === 'number')
                : parsed.data.medications.map((_, idx) => idx);
            }
          }
        } catch {
          // Fall back cleanly to workspace history below.
        }
      }

      if (!repeated) {
        const source = pastRx ?? workspace?.history[0]?.structured_rx;
        if (!source) {
          showToast('No previous approved prescription found');
          return;
        }
        repeated = {
          audio_quality: null,
          chief_complaints: [],
          diagnosis: source.diagnosis.map((d) => ({
            ...d,
            source_quote: null,
            confidence: null,
          })),
          investigations: source.investigations.map((i) => ({ ...i, source_quote: null })),
          advice: source.advice.map((a) => ({ ...a, source_quote: null })),
          prior_meds_mentioned_not_prescribed: [],
          follow_up: null,
          medications: source.medications.map((m) => ({
            ...m,
            source_quote: null,
            confidence: null,
          })),
        };
        confirmIndexes = repeated.medications.map((_, idx) => idx);
      }

      const needsConfirm = new Set(confirmIndexes);
      await applyDraftObject(
        repeated,
        null,
        needsConfirm.size > 0
          ? 'Copied previous Rx — tap each dose to confirm'
          : 'Copied previous prescription for review',
        needsConfirm,
      );
    },
    [activeEncounterId, applyDraftObject, enabledDocks, liveDocks, showToast, workspace?.history],
  );

  const handleApplyTemplate = (tpl: ConsultTemplate) => {
    const merged: RxDraft = {
      ...rx,
      chief_complaints:
        tpl.rx.chief_complaints && rx.chief_complaints.length === 0
          ? tpl.rx.chief_complaints
          : rx.chief_complaints,
      diagnosis: tpl.rx.diagnosis && rx.diagnosis.length === 0 ? tpl.rx.diagnosis : rx.diagnosis,
      advice: tpl.rx.advice && rx.advice.length === 0 ? tpl.rx.advice : rx.advice,
      follow_up: tpl.rx.follow_up ?? rx.follow_up,
      medications: [...rx.medications, ...(tpl.rx.medications ?? [])],
    };
    setShowTemplatePicker(false);
    setShowMoreMenu(false);
    void applyDraftObject(merged, aiDraft, `Applied template: ${tpl.label}`);
  };

  const handleSaveVitals = async () => {
    if (!activeEncounterId) return;
    const encounterId = activeEncounterId;
    const isCurrent = () => currentEncounterIdRef.current === encounterId;
    setSavingVitals(true);
    try {
      const parsedTemp = vitalsTemp.trim() ? Number(vitalsTemp.trim()) : null;
      const parsedWeight = vitalsWeight.trim() ? Number(vitalsWeight.trim()) : null;
      const parsedPulse = vitalsPulse.trim() ? Number.parseInt(vitalsPulse.trim(), 10) : null;
      const parsedSpo2 = vitalsSpo2.trim() ? Number.parseInt(vitalsSpo2.trim(), 10) : null;

      const updated = await patchConsultVitals(encounterId, {
        bp: vitalsBp.trim(),
        temp_f: parsedTemp !== null && Number.isFinite(parsedTemp) ? parsedTemp : null,
        weight_kg: parsedWeight !== null && Number.isFinite(parsedWeight) ? parsedWeight : null,
        pulse: parsedPulse !== null && Number.isFinite(parsedPulse) ? parsedPulse : null,
        spo2: parsedSpo2 !== null && Number.isFinite(parsedSpo2) ? parsedSpo2 : null,
      });
      if (!isCurrent()) return;
      setWorkspace((prev) =>
        prev?.encounter.id === encounterId
          ? {
              ...prev,
              encounter: { ...prev.encounter, vitals: updated },
              patient: {
                ...prev.patient,
                weight_kg:
                  parsedWeight !== null && Number.isFinite(parsedWeight)
                    ? parsedWeight
                    : prev.patient.weight_kg,
              },
            }
          : prev,
      );
      setShowVitalsPopover(false);
      const checked = await checkConsultSafety(encounterId, currentRxRef.current);
      if (!isCurrent()) return;
      setSafetyAlerts(checked.alerts);
      showToast('Vitals updated');
    } catch (err) {
      if (!isCurrent()) return;
      setErrorMsg(err instanceof Error ? err.message : 'Could not update vitals');
    } finally {
      setSavingVitals(false);
    }
  };

  // A dock saved a new weight: keep the vitals popover and safety alerts on that value, so a later
  // "save vitals" cannot write the old weight back.
  const handleWeightSynced = (encounterId: string, weightKg: number) => {
    const isCurrent = () => currentEncounterIdRef.current === encounterId;
    if (!isCurrent()) return;
    setVitalsWeight(String(weightKg));
    setWorkspace((prev) =>
      prev?.encounter.id === encounterId
        ? {
            ...prev,
            encounter: {
              ...prev.encounter,
              vitals: { ...prev.encounter.vitals, weight_kg: weightKg },
            },
            patient: { ...prev.patient, weight_kg: weightKg },
          }
        : prev,
    );
    void checkConsultSafety(encounterId, currentRxRef.current)
      .then((checked) => {
        if (isCurrent()) setSafetyAlerts(checked.alerts);
      })
      .catch(() => {
        if (isCurrent()) setErrorMsg('Weight saved, but the safety check could not be refreshed');
      });
  };

  // Text field sync helpers
  const handleComplaintsChange = (val: string) => {
    setComplaintsText(val);
    setApprovedInfo(null);
    const items = val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((text) => ({ text, source_quote: null, confidence: null }));
    setRx((prev) => ({ ...prev, chief_complaints: items }));
  };

  const appendComplaintSuggestion = (label: string) => {
    const existing = complaintsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!existing.some((x) => x.toLowerCase() === label.toLowerCase())) {
      const next = [...existing, label].join(', ');
      handleComplaintsChange(next);
    }
    setShowComplaintsSuggest(false);
  };

  const handleDiagnosisChange = (
    val: string,
    certainty: 'provisional' | 'confirmed' = diagnosisCertainty,
  ) => {
    setDiagnosisText(val);
    setDiagnosisCertainty(certainty);
    setApprovedInfo(null);
    const items = val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((text) => ({ text, certainty, source_quote: null, confidence: null }));
    setRx((prev) => ({ ...prev, diagnosis: items }));
  };

  const handleTestsChange = (val: string) => {
    setTestsText(val);
    setApprovedInfo(null);
    const items = val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((name) => ({ name, source_quote: null }));
    setRx((prev) => ({ ...prev, investigations: items }));
  };

  const handleAdviceChange = (val: string) => {
    setAdviceText(val);
    setApprovedInfo(null);
    const items = val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((text) => ({ text, source_quote: null }));
    setRx((prev) => ({ ...prev, advice: items }));
  };

  const handleFollowUpChange = (val: string) => {
    setFollowUpText(val);
    setApprovedInfo(null);
    setRx((prev) => ({ ...prev, follow_up: parseFollowUpInput(val) }));
  };

  const handleRemoveMedication = (index: number) => {
    setApprovedInfo(null);
    setOverrides({});
    setRx((prev) => ({
      ...prev,
      medications: prev.medications.filter((_, i) => i !== index),
    }));
    setConfirmedUngrounded((prev) => {
      const next = new Set<number>();
      for (const idx of prev) {
        if (idx < index) next.add(idx);
        else if (idx > index) next.add(idx - 1);
      }
      return next;
    });
    setUnconfirmedRepeatedDoses((prev) => {
      const next = new Set<number>();
      for (const idx of prev) {
        if (idx < index) next.add(idx);
        else if (idx > index) next.add(idx - 1);
      }
      return next;
    });
  };

  const resolvedDocks = enabledDocks ?? liveDocks ?? [];
  const waitingCount = queue.filter(
    (q) => q.status === 'in_consult' || q.status === 'waiting',
  ).length;
  const nextWaiting = queue.find(
    (q) =>
      q.encounter_id !== activeEncounterId && (q.status === 'waiting' || q.status === 'in_consult'),
  );

  const queuePopover = (
    <div className="relative" ref={queueMenuRef}>
      <button
        type="button"
        onClick={() => setShowQueueMenu((v) => !v)}
        aria-expanded={showQueueMenu}
        className="inline-flex items-center gap-gutter-xs h-9 px-gutter-md rounded border border-light-outline-variant bg-light-surface hover:bg-light-surface-container-low font-label text-label-sm text-light-on-surface transition-colors duration-state-change"
      >
        <span>{`Queue (${waitingCount})`}</span>
        <ChevronDown className="w-4 h-4 text-light-outline" aria-hidden="true" />
      </button>

      {showQueueMenu && (
        <div
          role="menu"
          aria-label="Consultation queue"
          className="absolute left-0 top-11 w-72 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xs shadow-card z-40 anim-surface-enter flex flex-col gap-0.5"
        >
          {queue.length === 0 ? (
            <div className="px-gutter-sm py-gutter-sm font-body text-body-sm text-light-on-surface-variant">
              No patients in today’s queue.
            </div>
          ) : (
            queue.map((item) => {
              const active = item.encounter_id === activeEncounterId;
              const ageSex = formatAgeSex(item.patient.age_years, item.patient.sex);
              return (
                <button
                  key={item.encounter_id}
                  type="button"
                  onClick={() => {
                    setShowQueueMenu(false);
                    navigate(`/consult/${item.encounter_id}`);
                  }}
                  className={cn(
                    'w-full text-left px-gutter-sm py-gutter-xs rounded flex items-center justify-between gap-gutter-sm transition-colors duration-state-change',
                    active
                      ? 'bg-light-primary-container text-light-on-primary-container font-label text-label-sm'
                      : 'hover:bg-light-surface-container font-body text-body-sm text-light-on-surface',
                  )}
                >
                  <span className="truncate">
                    {item.patient.full_name}
                    {ageSex ? ` · ${ageSex}` : ''}
                  </span>
                  <span className="font-mono text-mono-sm text-light-outline tabular-nums shrink-0">
                    {active ? 'Now' : `#${item.token_number}`}
                  </span>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );

  const headerRight = (
    <>
      <button
        type="button"
        onClick={() => navigate('/patients')}
        className="inline-flex items-center gap-gutter-sm h-9 px-gutter-md rounded bg-light-surface-container-low border border-light-outline-variant text-light-outline hover:border-light-primary font-body text-body-sm transition-colors duration-state-change"
      >
        <Search className="w-4 h-4" aria-hidden="true" />
        <span className="hidden sm:inline">Search patient...</span>
        <span className="font-mono text-mono-sm text-light-outline ml-gutter-xs hidden sm:inline">
          ⌘K
        </span>
      </button>
      <div
        className="w-8 h-8 rounded-full bg-light-primary-container text-light-on-primary-container flex items-center justify-center font-label text-label-sm shrink-0"
        title={workspace?.clinic.doctor_name ?? 'Doctor'}
      >
        {initialsOf(workspace?.clinic.doctor_name ?? 'DR')}
      </div>
    </>
  );

  const vitalsSummary = workspace ? formatVitalsLine(workspace.encounter.vitals) : '';
  const patientAgeSex = workspace
    ? formatAgeSex(workspace.patient.age_years, workspace.patient.sex)
    : '';

  const content = (
    <ClinicChrome
      active="consult"
      clinicName={workspace?.clinic.name ?? 'Clinic OS'}
      offline={isOffline}
      onNavigate={navigate}
      headerLeft={queuePopover}
      headerRight={headerRight}
    >
      {loading ? (
        <div className="flex-1 p-gutter-xl max-w-3xl w-full mx-auto">
          <ConsultExtractingSkeleton state="extracting" caption="Loading consultation workspace…" />
        </div>
      ) : !workspace ? (
        <div className="flex-1 p-gutter-xl flex items-center justify-center">
          <div className="max-w-md w-full bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl text-center flex flex-col items-center gap-gutter-md">
            <h1 className="font-headline text-headline-md text-light-on-surface">
              No active patient in consultation
            </h1>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              {errorMsg ?? 'Check in a walk-in patient from Front Desk to begin a consultation.'}
            </p>
            <button
              type="button"
              onClick={() => navigate('/reception')}
              className="min-h-[40px] px-gutter-lg rounded-lg bg-clinical-teal hover:bg-clinical-teal-hover text-light-on-primary font-label text-label-sm inline-flex items-center gap-gutter-xs"
            >
              <span>Open Front Desk</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : (
        <main className="flex-1 grid grid-cols-1 lg:grid-cols-[55fr_45fr] min-h-0">
          {/* LEFT PANE (55%): Calm, Spacious Clinical Form */}
          <section
            aria-label="Consultation notes and prescription"
            className="bg-light-background flex flex-col justify-between min-w-0 border-r border-light-outline-variant print:hidden"
          >
            <div className="p-gutter-xl flex flex-col gap-gutter-xl max-w-3xl w-full mx-auto">
              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-lg bg-safety-red-bg text-on-safety-red-bg border border-safety-red/20 px-gutter-md py-gutter-sm flex items-center justify-between gap-gutter-sm text-body-sm"
                >
                  <span className="inline-flex items-center gap-gutter-xs">
                    <AlertCircle className="w-4 h-4 text-safety-red shrink-0" aria-hidden="true" />
                    <span>{errorMsg}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setErrorMsg(null)}
                    aria-label="Dismiss error"
                    className="p-1"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}

              {/* Single Quiet Top Row: Patient + Allergy + Vitals + Recording Controls */}
              <div className="flex flex-wrap items-center justify-between gap-gutter-sm pb-gutter-md border-b border-light-outline-variant">
                <div
                  className="flex flex-wrap items-center gap-gutter-sm min-w-0 relative"
                  ref={vitalsPopoverRef}
                >
                  <h1 className="font-headline text-title-md text-light-on-surface whitespace-nowrap">
                    {patientAgeSex
                      ? `${workspace.patient.full_name} · ${patientAgeSex}`
                      : workspace.patient.full_name}
                  </h1>

                  {workspace.patient.allergies.map((allergy) => (
                    <span
                      key={allergy.substance}
                      className="px-gutter-sm py-gutter-xs rounded-full bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm whitespace-nowrap"
                    >
                      {`Allergy: ${allergy.substance}`}
                    </span>
                  ))}

                  <button
                    type="button"
                    onClick={() => setShowVitalsPopover((v) => !v)}
                    className="font-body text-body-sm text-light-on-surface-variant hover:text-light-on-surface tabular-nums whitespace-nowrap underline-offset-4 hover:underline"
                    title="Edit vitals"
                  >
                    {vitalsSummary || '+ Vitals'}
                  </button>

                  {showVitalsPopover && (
                    <div className="absolute left-0 top-9 z-30 w-80 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-md shadow-card anim-surface-enter flex flex-col gap-gutter-sm">
                      <div className="font-label text-label-sm text-light-on-surface">
                        Update Vitals
                      </div>
                      <div className="grid grid-cols-2 gap-gutter-sm">
                        <label className="flex flex-col gap-1">
                          <span className="font-label text-label-sm text-light-on-surface-variant">
                            BP
                          </span>
                          <input
                            type="text"
                            value={vitalsBp}
                            onChange={(e) => setVitalsBp(e.target.value)}
                            placeholder="120/80"
                            className="h-8 px-gutter-sm rounded border border-light-outline-variant font-mono text-body-sm"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="font-label text-label-sm text-light-on-surface-variant">
                            Temp (°F)
                          </span>
                          <input
                            type="number"
                            step="0.1"
                            value={vitalsTemp}
                            onChange={(e) => setVitalsTemp(e.target.value)}
                            placeholder="98.6"
                            className="h-8 px-gutter-sm rounded border border-light-outline-variant font-mono text-body-sm"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="font-label text-label-sm text-light-on-surface-variant">
                            Weight (kg)
                          </span>
                          <input
                            type="number"
                            step="0.1"
                            value={vitalsWeight}
                            onChange={(e) => setVitalsWeight(e.target.value)}
                            placeholder="70"
                            className="h-8 px-gutter-sm rounded border border-light-outline-variant font-mono text-body-sm"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="font-label text-label-sm text-light-on-surface-variant">
                            Pulse (bpm)
                          </span>
                          <input
                            type="number"
                            value={vitalsPulse}
                            onChange={(e) => setVitalsPulse(e.target.value)}
                            placeholder="78"
                            className="h-8 px-gutter-sm rounded border border-light-outline-variant font-mono text-body-sm"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="font-label text-label-sm text-light-on-surface-variant">
                            SpO2 (%)
                          </span>
                          <input
                            type="number"
                            value={vitalsSpo2}
                            onChange={(e) => setVitalsSpo2(e.target.value)}
                            placeholder="98"
                            className="h-8 px-gutter-sm rounded border border-light-outline-variant font-mono text-body-sm"
                          />
                        </label>
                      </div>
                      <div className="flex justify-end gap-gutter-sm pt-1">
                        <button
                          type="button"
                          onClick={() => setShowVitalsPopover(false)}
                          className="min-h-[32px] px-gutter-sm font-label text-label-sm text-light-on-surface-variant"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={savingVitals}
                          onClick={() => void handleSaveVitals()}
                          className="min-h-[32px] px-gutter-md rounded bg-clinical-teal text-light-on-primary font-label text-label-sm"
                        >
                          {savingVitals ? 'Saving…' : 'Save'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Capture + Dictate + ••• Overflow */}
                <div
                  className="flex items-center gap-gutter-xs relative shrink-0"
                  ref={headerControlsRef}
                >
                  {workspace.scribe_mode === 'ambient' && workspace.ambient_consent_granted && (
                    <DockSlot
                      name="consult.capture"
                      props={{
                        encounterId: workspace.encounter.id,
                        onDraft: handleScribeDraft,
                        onFallback: handleScribeFallback,
                      }}
                    />
                  )}

                  <DockSlot
                    name="consult.dictate"
                    props={{
                      encounterId: workspace.encounter.id,
                      currentDraft: rx,
                      onMergedDraft: handleQuickDictateMerged,
                      onDraft: handleScribeDraft,
                    }}
                  />

                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreMenu((v) => !v);
                      setShowTemplatePicker(false);
                    }}
                    title="More actions"
                    aria-label="More actions"
                    aria-expanded={showMoreMenu}
                    className="inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-full border border-light-outline-variant bg-light-surface text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change"
                  >
                    <MoreHorizontal className="w-[18px] h-[18px]" aria-hidden="true" />
                  </button>

                  {showMoreMenu && (
                    <div
                      role="menu"
                      aria-label="Consultation actions"
                      className="absolute right-0 top-12 w-56 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xs shadow-card z-30 anim-surface-enter flex flex-col gap-0.5"
                    >
                      <button
                        type="button"
                        disabled={workspace.history.length === 0}
                        onClick={() => void handleRepeatLastRx()}
                        className="w-full text-left px-gutter-sm py-gutter-xs rounded hover:bg-light-surface-container disabled:opacity-40 font-body text-body-sm text-light-on-surface inline-flex items-center gap-2"
                      >
                        <RotateCcw className="w-3.5 h-3.5 text-light-outline" aria-hidden="true" />
                        <span>Repeat Last Rx</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowTemplatePicker((v) => !v)}
                        className="w-full text-left px-gutter-sm py-gutter-xs rounded hover:bg-light-surface-container font-body text-body-sm text-light-on-surface inline-flex items-center gap-2"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-ai-indigo" aria-hidden="true" />
                        <span>Apply Template</span>
                      </button>
                      {showTemplatePicker && (
                        <div className="border-t border-light-outline-variant mt-1 pt-1 flex flex-col gap-0.5">
                          {CONSULT_TEMPLATES.map((tpl) => (
                            <button
                              key={tpl.id}
                              type="button"
                              onClick={() => handleApplyTemplate(tpl)}
                              className="w-full text-left px-gutter-md py-1 rounded hover:bg-light-primary-container font-label text-label-sm text-light-on-surface"
                            >
                              {tpl.label}
                            </button>
                          ))}
                        </div>
                      )}
                      <DockSlot
                        key={workspace.encounter.id}
                        name="consult.actions"
                        props={{
                          encounterId: workspace.encounter.id,
                          onWeightSynced: (weightKg: number) =>
                            handleWeightSynced(workspace.encounter.id, weightKg),
                          onApplyRx: handleScribeDraft,
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>

              {workspace.scribe_mode === 'ambient' && !workspace.ambient_consent_granted && (
                <p
                  role="status"
                  className="font-body text-body-sm text-light-on-surface-variant -mt-gutter-md"
                >
                  Ambient recording consent not recorded — use Quick Dictation or manual entry.
                </p>
              )}

              {scribeFallbackNote && (
                <p
                  role="status"
                  className="font-body text-body-sm text-light-on-surface-variant -mt-gutter-md"
                >
                  {scribeFallbackNote}
                </p>
              )}

              {/* Clean Plain White Text Boxes (Complaints + Diagnosis) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-lg">
                <div className="relative">
                  <label className="bg-light-surface border border-light-outline-variant focus-within:border-light-primary rounded-lg p-gutter-md flex flex-col gap-gutter-xs">
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      Complaints
                    </span>
                    <input
                      type="text"
                      value={complaintsText}
                      onFocus={() => setShowComplaintsSuggest(true)}
                      onBlur={() => {
                        if (typeof window !== 'undefined') {
                          window.setTimeout(() => setShowComplaintsSuggest(false), 150);
                        }
                      }}
                      onChange={(e) => handleComplaintsChange(e.target.value)}
                      placeholder="Fever, dry cough x 3 days"
                      className="w-full border-0 p-0 focus:ring-0 font-body text-body-md text-light-on-surface bg-transparent placeholder:text-light-outline"
                    />
                  </label>
                  {showComplaintsSuggest && (
                    <div className="absolute left-0 right-0 top-full mt-gutter-xs bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xs shadow-card z-20 flex flex-wrap gap-gutter-xs">
                      {COMPLAINT_SUGGESTIONS.map((item) => (
                        <button
                          key={item}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            appendComplaintSuggestion(item);
                          }}
                          className="px-gutter-sm py-gutter-xs rounded bg-light-surface-container font-label text-label-sm text-light-on-surface hover:bg-light-primary-container"
                        >
                          + {item}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="bg-light-surface border border-light-outline-variant focus-within:border-light-primary rounded-lg p-gutter-md flex flex-col gap-gutter-xs">
                  <div className="flex items-center justify-between gap-gutter-xs">
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      Diagnosis
                    </span>
                    <select
                      aria-label="Diagnosis certainty"
                      value={diagnosisCertainty}
                      onChange={(e) =>
                        handleDiagnosisChange(
                          diagnosisText,
                          e.target.value === 'confirmed' ? 'confirmed' : 'provisional',
                        )
                      }
                      className="border-0 py-0 pl-0 pr-5 bg-transparent font-label text-label-sm text-light-on-surface-variant focus:ring-0"
                    >
                      <option value="provisional">Provisional</option>
                      <option value="confirmed">Confirmed</option>
                    </select>
                  </div>
                  <input
                    type="text"
                    aria-label="Diagnosis"
                    value={diagnosisText}
                    onChange={(e) => handleDiagnosisChange(e.target.value)}
                    placeholder="Acute Viral Fever"
                    className="w-full border-0 p-0 focus:ring-0 font-body text-body-md text-light-on-surface bg-transparent placeholder:text-light-outline"
                  />
                </div>
              </div>

              {/* Prior meds mentioned by patient/family (never copied into Rx table) */}
              {rx.prior_meds_mentioned_not_prescribed.length > 0 && (
                <p className="font-body text-body-sm text-light-on-surface-variant -mt-gutter-md">
                  Mentioned as prior meds (not prescribed):{' '}
                  {rx.prior_meds_mentioned_not_prescribed.map((p) => p.name).join(', ')}
                </p>
              )}

              {/* Crisp, Airy 1-Row-Per-Medicine Table */}
              <ConsultMedicationsTable
                medications={rx.medications}
                aiDraft={aiDraft}
                safetyAlerts={safetyAlerts}
                overrides={overrides}
                confirmedUngrounded={confirmedUngrounded}
                unconfirmedUngroundedIndexes={unconfirmedUngrounded}
                unconfirmedRepeatedDoses={unconfirmedRepeatedDoses}
                onChangeMedications={(nextMeds) => {
                  setApprovedInfo(null);
                  setOverrides((prev) => {
                    const next: Record<string, string> = {};
                    for (const [k, v] of Object.entries(prev)) {
                      if (!k.startsWith('MAX_DAILY_DOSE:')) next[k] = v;
                    }
                    return next;
                  });
                  setRx((prev) => ({ ...prev, medications: nextMeds }));
                }}
                onConfirmUngrounded={(idx) => {
                  setConfirmedUngrounded((prev) => {
                    const next = new Set(prev);
                    next.add(idx);
                    return next;
                  });
                }}
                onConfirmRepeatedDose={(idx) => {
                  setUnconfirmedRepeatedDoses((prev) => {
                    const next = new Set(prev);
                    next.delete(idx);
                    return next;
                  });
                }}
                onRemoveMedication={handleRemoveMedication}
                onSetOverride={(key, reason) =>
                  setOverrides((prev) => ({ ...prev, [key]: reason }))
                }
                onClearOverride={(key) =>
                  setOverrides((prev) =>
                    Object.fromEntries(Object.entries(prev).filter(([k]) => k !== key)),
                  )
                }
                addInputRef={addMedInputRef}
              />

              {/* Clean 3-Column Bottom Row: Tests, Advice, Follow-Up */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-lg">
                <label className="bg-light-surface border border-light-outline-variant focus-within:border-light-primary rounded-lg p-gutter-md flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Tests
                  </span>
                  <input
                    type="text"
                    value={testsText}
                    onChange={(e) => handleTestsChange(e.target.value)}
                    placeholder="CBC if fever > 5 days"
                    className="w-full border-0 p-0 focus:ring-0 font-body text-body-sm text-light-on-surface bg-transparent placeholder:text-light-outline"
                  />
                </label>

                <label className="bg-light-surface border border-light-outline-variant focus-within:border-light-primary rounded-lg p-gutter-md flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Advice
                  </span>
                  <input
                    type="text"
                    value={adviceText}
                    onChange={(e) => handleAdviceChange(e.target.value)}
                    placeholder="Steam inhalation, stay hydrated"
                    className="w-full border-0 p-0 focus:ring-0 font-body text-body-sm text-light-on-surface bg-transparent placeholder:text-light-outline"
                  />
                </label>

                <div className="relative">
                  <label className="bg-light-surface border border-light-outline-variant focus-within:border-light-primary rounded-lg p-gutter-md flex flex-col gap-gutter-xs">
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      Follow-Up
                    </span>
                    <input
                      type="text"
                      value={followUpText}
                      onFocus={() => setShowFollowUpPresets(true)}
                      onBlur={() => {
                        if (typeof window !== 'undefined') {
                          window.setTimeout(() => setShowFollowUpPresets(false), 150);
                        }
                      }}
                      onChange={(e) => handleFollowUpChange(e.target.value)}
                      placeholder="After 3 days"
                      className="w-full border-0 p-0 focus:ring-0 font-body text-body-sm text-light-on-surface bg-transparent placeholder:text-light-outline"
                    />
                  </label>
                  {showFollowUpPresets && (
                    <div className="absolute left-0 right-0 top-full mt-gutter-xs bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xs shadow-card z-20 flex flex-col gap-0.5">
                      {FOLLOW_UP_PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            setFollowUpText(preset.label);
                            setRx((prev) => ({ ...prev, follow_up: preset.value }));
                            setShowFollowUpPresets(false);
                          }}
                          className="text-left px-gutter-sm py-1 rounded hover:bg-light-surface-container font-body text-body-sm text-light-on-surface"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Post-approval handoff card (T-024 slots into consult.handoff) */}
              {approvedInfo && (
                <div
                  role="status"
                  className="bg-safety-green-bg/50 border border-safety-green/25 rounded-lg px-gutter-lg py-gutter-md flex flex-wrap items-center justify-between gap-gutter-md anim-surface-enter"
                >
                  <div className="flex items-center gap-gutter-sm">
                    <CheckCircle2
                      className="w-4 h-4 text-safety-green shrink-0"
                      aria-hidden="true"
                    />
                    <span className="font-label text-label-sm text-on-safety-green-bg">
                      Prescription v{approvedInfo.prescription.version} approved & saved
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-gutter-sm">
                    <DockSlot
                      name="consult.handoff"
                      props={{
                        encounterId: workspace.encounter.id,
                        prescription: approvedInfo.prescription,
                        patient: workspace.patient,
                        clinic: workspace.clinic,
                      }}
                    />
                    <ConsultPrintShareBar
                      prescription={approvedInfo.prescription}
                      patient={workspace.patient}
                      clinic={workspace.clinic}
                      language={previewLanguage}
                      onNotify={showToast}
                    />
                    {nextWaiting && (
                      <button
                        type="button"
                        onClick={() => navigate(`/consult/${nextWaiting.encounter_id}`)}
                        className="min-h-[34px] px-gutter-md rounded bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm inline-flex items-center gap-1.5"
                      >
                        <span>Next: {nextWaiting.patient.full_name}</span>
                        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Quiet Sticky Footer: minimal status + Save draft + Approve, Print & Send (⌘↵) */}
            <footer className="bg-light-surface border-t border-light-outline-variant px-gutter-xl py-gutter-md flex items-center justify-between gap-gutter-lg sticky bottom-0 z-20">
              <button
                type="button"
                disabled={savingDraft}
                onClick={() => void handleSaveDraft()}
                className="font-label text-label-lg text-light-on-surface-variant hover:text-light-on-surface disabled:opacity-50"
              >
                {savingDraft ? 'Saving…' : 'Save draft'}
              </button>

              <div data-approve-blocker={blockedReason ? 'true' : undefined}>
                <ApproveActionButton
                  state={approveState}
                  {...(blockedReason ? { blockedReason } : {})}
                  onApprove={() => void handleApprove()}
                />
              </div>
            </footer>
          </section>

          {/* RIGHT PANE (45%): Spacious Single-Language A4 Prescription Paper */}
          <ConsultPrescriptionPreview
            clinic={workspace.clinic}
            patient={workspace.patient}
            rx={rx}
            encounterDateIso={workspace.encounter.created_at}
            history={workspace.history}
            onRepeatRx={(pastRx) => void handleRepeatLastRx(pastRx)}
            language={previewLanguage}
            onLanguageChange={setPreviewLanguage}
          />
        </main>
      )}

      <ClinicalToast visible={Boolean(toastMsg)} message={toastMsg ?? ''} />
    </ClinicChrome>
  );

  if (enabledDocks !== undefined || !hasInitial) {
    return (
      <DockProvider docks={webDocks} enabled={resolvedDocks}>
        {content}
      </DockProvider>
    );
  }
  return content;
}
