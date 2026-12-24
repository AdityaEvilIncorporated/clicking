import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AdminKpiSkeleton,
  AppBootLoader,
  ApproveActionButton,
  ClinicalToast,
  ConsultExtractingSkeleton,
  DockToggleSwitch,
  EmptyQueueState,
  LiveSidebarPreview,
  LockedFeatureCard,
  MicBlockedRecovery,
  OfflineHairlineBar,
  QueueSkeleton,
  ScribeRecordingBar,
  TableSkeleton,
  Area,
  Choice,
  Dialog,
  Field,
  FilledButton,
  Frame,
  LongList,
  MessageLine,
  OfflineMessage,
  OnOff,
  OpeningSoma,
  RecordingBars,
  RecordingTimer,
  SelectField,
  SkeletonRows,
  Table,
  Tabs,
  WordAction,
  colors,
  loadDevanagariFont,
  type ApproveButtonState,
  type ConsultExtractedData,
  type ScribeRecordingState,
} from '@clinic-os/ui';
import { clinicMenu } from '../lib/clinic-menu';

const INITIAL_EXTRACTED_DATA: ConsultExtractedData = {
  complaints: 'Fever, dry cough x 3d',
  diagnosis: 'Acute Viral Fever',
  medicines: [
    {
      id: 'rx-1',
      name: 'Dolo 650 Tab',
      frequency: '1-1-1',
      timing: 'After food',
      duration: '5d',
    },
    {
      id: 'rx-2',
      name: 'Pan-D Cap',
      frequency: null,
      timing: 'Before food',
      duration: '5d',
    },
    {
      id: 'rx-3',
      name: 'Montair LC Tab',
      frequency: '0-0-1',
      timing: 'Night',
      duration: '5d',
    },
  ],
};

const SYNTHETIC_QUEUE_ROWS = [
  { token: 'A-14', name: 'Synthetic Patient A', meta: '48M · Fever', status: 'In Cabin' },
  { token: 'A-15', name: 'Synthetic Patient B', meta: '34F · Follow-up', status: 'Waiting' },
  { token: 'A-16', name: 'Synthetic Patient C', meta: '62M · BP Check', status: 'Waiting' },
  { token: 'A-17', name: 'Synthetic Patient D', meta: '29F · Cough', status: 'Waiting' },
] as const;

const LOCKED_SWATCHES = [
  { name: 'clinical-teal', hex: colors['clinical-teal'] },
  { name: 'clinical-teal-hover', hex: colors['clinical-teal-hover'] },
  { name: 'obsidian', hex: colors.obsidian },
  { name: 'ai-indigo', hex: colors['ai-indigo'] },
  { name: 'safety-green', hex: colors['safety-green'] },
  { name: 'safety-amber', hex: colors['safety-amber'] },
  { name: 'safety-red', hex: colors['safety-red'] },
  { name: 'light-background', hex: colors['light-background'] },
] as const;

const SOMA_WAITING = Array.from({ length: 300 }, (_, i) => ({
  token: `A-${i + 1}`,
  name: `Test Person ${i + 1}`,
}));

const SOMA_BILLS = [
  { id: 'b1', name: 'Test Person A', paid: '₹500', due: '₹0' },
  { id: 'b2', name: 'Test Person B', paid: '₹200', due: '₹300' },
];

const somaRow = (row: (typeof SOMA_WAITING)[number]) => (
  <>
    <strong className="w-14 text-soma-lg font-semibold">{row.token}</strong>
    <span>{row.name}</span>
  </>
);

const somaRowKey = (row: (typeof SOMA_WAITING)[number]) => row.token;

function SomaRecordingDemo() {
  const [paused, setPaused] = useState(false);
  const clock = useRef({ total: 0, since: Date.now() });
  const elapsed = useCallback(
    () => clock.current.total + (paused ? 0 : Date.now() - clock.current.since),
    [paused],
  );
  // Stands in for the microphone: the real screen passes the measured level.
  const level = useCallback(() => 0.2 + 0.8 * Math.abs(Math.sin(Date.now() / 230)), []);
  const toggle = () => {
    if (paused) clock.current.since = Date.now();
    else clock.current.total += Date.now() - clock.current.since;
    setPaused(!paused);
  };
  return (
    <div className="flex items-center gap-5" data-testid="soma-recording">
      <span className="font-semibold">{paused ? 'Paused' : 'Listening'}</span>
      <RecordingTimer getElapsedMs={elapsed} />
      <RecordingBars getLevel={level} paused={paused} className="flex-1" />
      <WordAction onClick={toggle}>{paused ? 'Carry on' : 'Pause'}</WordAction>
    </div>
  );
}

/** Keeps the queue to itself, so calling a patient redraws the list and nothing else. */
function SomaQueueDemo() {
  const [waiting, setWaiting] = useState(SOMA_WAITING);
  return (
    <>
      <WordAction onClick={() => setWaiting((rows) => rows.slice(1))}>Call next</WordAction>
      <LongList
        label="Waiting patients"
        items={waiting}
        itemKey={somaRowKey}
        renderItem={somaRow}
      />
    </>
  );
}

/** The Soma look (docs/DESIGN.md). Screens move to these one task at a time. */
function SomaKit() {
  const [pay, setPay] = useState<'cash' | 'upi' | 'later' | null>(null);
  const [tab, setTab] = useState<'waiting' | 'print'>('waiting');
  const [tv, setTv] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!busy) return;
    const timer = window.setTimeout(() => setBusy(false), 1500);
    return () => window.clearTimeout(timer);
  }, [busy]);

  return (
    <section
      aria-labelledby="soma-kit"
      data-testid="soma-kit"
      className="bg-white font-soma text-soma-md text-soma-ink"
    >
      <h2 id="soma-kit" className="p-5 font-soma-head text-soma-title">
        Soma look
      </h2>

      <div className="flex flex-wrap items-stretch">
        <Area tone="side" className="flex min-w-0 flex-[1_1_320px] flex-col gap-4">
          <h3 className="text-soma-h2">Fields and choices</h3>
          <Field label="Patient phone" placeholder="10 digits" />
          <Field label="Age in years" error="Age is missing" />
          <SelectField label="Visit type">
            <option>New visit</option>
            <option>Follow-up</option>
          </SelectField>
          <Choice
            label="Pay by"
            value={pay}
            onChange={setPay}
            options={[
              { value: 'cash', label: 'Cash' },
              { value: 'upi', label: 'UPI' },
              { value: 'later', label: 'Later' },
            ]}
          />
          <OnOff label="Show TV board" checked={tv} onChange={setTv} />
          <Area tone="band" className="flex items-center justify-between gap-4">
            <span className="text-soma-lg">Fee ₹500</span>
            <FilledButton busy={busy} busyLabel="Printing" onClick={() => setBusy(true)}>
              Give token
            </FilledButton>
          </Area>
          <WordAction className="self-start" onClick={() => setAsking(true)}>
            Cancel token
          </WordAction>
        </Area>

        <Area tone="work" className="min-w-0 flex-[2_1_420px]">
          <Tabs
            label="Front desk lists"
            value={tab}
            onChange={setTab}
            tabs={[
              {
                id: 'waiting',
                label: 'Waiting',
                content: <SomaQueueDemo />,
              },
              {
                id: 'print',
                label: 'To print',
                content: (
                  <Table
                    caption="Bills to print"
                    rows={SOMA_BILLS}
                    rowKey={(r) => r.id}
                    minWidth={320}
                    columns={[
                      { id: 'name', header: 'Name', cell: (r) => r.name },
                      { id: 'paid', header: 'Paid', cell: (r) => r.paid, numeric: true },
                      { id: 'due', header: 'Due', cell: (r) => r.due, numeric: true },
                    ]}
                  />
                ),
              },
            ]}
          />
        </Area>
      </div>

      <Area tone="work" className="flex flex-col gap-4">
        <h3 className="text-soma-h2">Messages</h3>
        <OfflineMessage offline />
        <MessageLine tone="danger" lead="Allergy: penicillin.">
          Remove the medicine or type a reason.
        </MessageLine>
        <h3 className="text-soma-h2">Recording and loading</h3>
        <SomaRecordingDemo />
        <div className="flex flex-wrap items-center gap-10">
          <OpeningSoma />
          <div className="min-w-0 flex-1" data-testid="soma-loading">
            <SkeletonRows rows={2} label="Loading the queue" />
          </div>
        </div>
        <h3 className="text-soma-h2">Page frame</h3>
      </Area>
      <Frame
        items={clinicMenu({ role: 'owner', docks: ['reception-queue'] })}
        current="reception"
        clinicName="Test Clinic"
        menuLabel="Primary clinic navigation"
        className="!min-h-[260px]"
        onNavigate={() => undefined}
      >
        <Area tone="work">The work area of a page.</Area>
      </Frame>

      <Dialog
        open={asking}
        title="Cancel token A-12?"
        onClose={() => setAsking(false)}
        actions={
          <>
            <WordAction onClick={() => setAsking(false)}>Keep it</WordAction>
            <FilledButton onClick={() => setAsking(false)}>Cancel token</FilledButton>
          </>
        }
      >
        The patient leaves the queue.
      </Dialog>
    </section>
  );
}

export function UiKitPage() {
  const [recState, setRecState] = useState<ScribeRecordingState>('recording');
  const [elapsedSeconds, setElapsedSeconds] = useState(134);

  const [approveState, setApproveState] = useState<ApproveButtonState>('approved');
  const [toastVisible, setToastVisible] = useState(true);

  const [extractState, setExtractState] = useState<'extracting' | 'populated'>('extracting');
  const [extractedData, setExtractedData] = useState<ConsultExtractedData>(INITIAL_EXTRACTED_DATA);

  const [queueLoading, setQueueLoading] = useState(true);
  const [topOfflineDemo, setTopOfflineDemo] = useState(false);
  const [pharmacyRequested, setPharmacyRequested] = useState(false);
  const [micStatusNote, setMicStatusNote] = useState<string | null>(null);

  const [docks, setDocks] = useState({
    scribe: true,
    reception: true,
    pharmacy: true,
    tv: false,
  });

  const [rxLanguage, setRxLanguage] = useState<'en' | 'hi'>('en');

  useEffect(() => {
    if (recState !== 'recording') return;
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [recState]);

  function handleApprove() {
    setApproveState('saving');
    window.setTimeout(() => {
      setApproveState('approved');
      setToastVisible(true);
    }, 220);
  }

  function handleReplayDemo() {
    setApproveState('ready');
    setToastVisible(false);
    setExtractState('extracting');
    setExtractedData(INITIAL_EXTRACTED_DATA);
    setPharmacyRequested(false);
    setMicStatusNote(null);
  }

  function handleResolveMissing(medicineId: string, field: 'frequency' | 'timing' | 'duration') {
    setExtractedData((prev) => ({
      ...prev,
      medicines: prev.medicines.map((med) => {
        if (med.id !== medicineId) return med;
        if (field === 'frequency') return { ...med, frequency: '1-0-0' };
        if (field === 'timing') return { ...med, timing: 'Before food' };
        return { ...med, duration: '5d' };
      }),
    }));
  }

  async function handleLanguageSwitch(lang: 'en' | 'hi') {
    if (lang === 'hi') {
      await loadDevanagariFont();
    }
    setRxLanguage(lang);
  }

  return (
    <div className="min-h-screen bg-light-background text-light-on-background font-body">
      <OfflineHairlineBar offline={topOfflineDemo} pendingCount={2} />

      {/* Ultra-quiet 52px Top Bar (matching Stitch S1) */}
      <header className="h-[52px] bg-light-surface border-b border-light-outline-variant px-gutter-xl flex items-center justify-between">
        <div className="flex items-center gap-gutter-md">
          <div className="w-7 h-7 rounded bg-clinical-teal text-light-on-primary flex items-center justify-center font-headline text-label-lg">
            C
          </div>
          <span className="font-title text-title-md text-light-on-surface">Clinic OS</span>
          <span className="text-light-outline-variant">/</span>
          <span className="font-body text-body-sm text-light-on-surface-variant">
            Motion, Loading &amp; Edge States
          </span>
        </div>
        <div className="flex items-center gap-gutter-sm">
          <button
            type="button"
            onClick={() => setTopOfflineDemo((v) => !v)}
            className="px-gutter-sm py-0.5 rounded-full border border-light-outline-variant bg-light-surface hover:bg-light-surface-container text-light-on-surface-variant font-mono text-mono-sm transition-colors duration-state-change"
          >
            {topOfflineDemo ? 'Hide Offline Bar' : 'Preview Offline Bar'}
          </button>
          <span className="px-gutter-sm py-0.5 rounded-full bg-light-surface-container text-light-on-surface-variant font-mono text-mono-sm">
            prefers-reduced-motion
          </span>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-gutter-xl py-gutter-xl flex flex-col gap-section">
        {/* Page Intro */}
        <div className="flex flex-wrap items-end justify-between gap-gutter-md">
          <div className="flex flex-col gap-gutter-xs">
            <h1 className="font-headline text-headline-lg text-light-on-surface text-balance">
              States, Motion &amp; Loading Kit
            </h1>
            <p className="font-body text-body-md text-light-on-surface-variant text-pretty max-w-prose">
              Calm, zero-layout-shift transitions and quiet clinical recovery states for
              consultation, reception, and offline resilience.
            </p>
          </div>
          <button
            type="button"
            onClick={handleReplayDemo}
            className="min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface hover:bg-light-surface-container font-label text-label-sm text-light-on-surface transition-colors duration-state-change active:scale-[0.98]"
          >
            Replay Micro-Feedback
          </button>
        </div>

        {/* Row 1: Active Recording Bar + Approve Micro-Feedback */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-stretch">
          <article className="lg:col-span-7 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col justify-between gap-gutter-lg shadow-card">
            <div className="flex items-center justify-between gap-gutter-md">
              <div>
                <h2 className="font-title text-title-md text-light-on-surface">
                  Active Recording Bar
                </h2>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Refined indigo pill with 1.8s breathing dot, 5-bar calm waveform, and tabular
                  timer.
                </p>
              </div>
              <span className="font-mono text-mono-sm text-light-on-surface-variant">
                1.8s loop
              </span>
            </div>

            <div className="bg-light-surface-container-low border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col items-center justify-center gap-gutter-md">
              <ScribeRecordingBar
                state={recState}
                elapsedSeconds={elapsedSeconds}
                onStart={() => {
                  setElapsedSeconds(0);
                  setRecState('recording');
                }}
                onPause={() => setRecState('paused')}
                onResume={() => setRecState('recording')}
                onFinish={() => setRecState('idle')}
              />

              <div className="flex items-center gap-gutter-xs">
                {(['idle', 'recording', 'paused'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setRecState(s)}
                    className={`px-gutter-sm py-0.5 rounded font-mono text-mono-sm transition-colors duration-state-change ${
                      recState === s
                        ? 'bg-ai-indigo-soft text-ai-indigo'
                        : 'text-light-on-surface-variant hover:bg-light-surface-container'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          </article>

          <article className="lg:col-span-5 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col justify-between gap-gutter-lg shadow-card">
            <div className="flex items-center justify-between gap-gutter-md">
              <div>
                <h2 className="font-title text-title-md text-light-on-surface">
                  Approve Micro-Feedback
                </h2>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Click to morph button to emerald checkmark and trigger toast.
                </p>
              </div>
            </div>

            <div className="bg-light-surface-container-low border border-light-outline-variant rounded-xl p-gutter-lg flex flex-col justify-between gap-gutter-lg min-h-[140px]">
              <div className="flex items-center justify-between gap-gutter-sm">
                <div className="flex items-center gap-1">
                  {(['blocked', 'ready', 'approved'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => {
                        setApproveState(st);
                        setToastVisible(st === 'approved');
                      }}
                      className={`px-gutter-xs py-0.5 rounded font-mono text-mono-sm transition-colors duration-state-change ${
                        approveState === st
                          ? 'bg-light-primary-container text-light-on-primary-container'
                          : 'text-light-on-surface-variant hover:bg-light-surface-container'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
                <ApproveActionButton
                  state={approveState}
                  blockedReason="1 missing dose"
                  onApprove={handleApprove}
                />
              </div>

              <ClinicalToast visible={toastVisible} position="inline" />
            </div>
          </article>
        </section>

        {/* Row 2: AI Extracting Skeleton (<8s) + Queue & Patients Skeleton */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-stretch">
          <article
            data-testid="consult-skeleton-card"
            className="lg:col-span-6 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col justify-between gap-gutter-lg shadow-card"
          >
            <div className="flex items-center justify-between gap-gutter-md">
              <div>
                <h2 className="font-title text-title-md text-light-on-surface">
                  AI Extracting Skeleton (&lt;8s)
                </h2>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  1.4s directional shimmer inside clinical fields.
                </p>
              </div>
              <button
                type="button"
                data-testid="toggle-extract-state"
                onClick={() =>
                  setExtractState((prev) => (prev === 'extracting' ? 'populated' : 'extracting'))
                }
                className="shrink-0 whitespace-nowrap px-gutter-sm py-1 rounded border border-light-outline-variant font-mono text-mono-sm text-ai-indigo hover:bg-ai-indigo-soft transition-colors duration-state-change"
              >
                {extractState === 'extracting' ? 'Simulate JSON' : 'Show Shimmer'}
              </button>
            </div>

            <ConsultExtractingSkeleton
              state={extractState}
              data={extractedData}
              onResolveMissing={handleResolveMissing}
            />
          </article>

          <article
            data-testid="queue-skeleton-card"
            className="lg:col-span-6 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col justify-between gap-gutter-lg shadow-card"
          >
            <div className="flex items-center justify-between gap-gutter-md">
              <div>
                <h2 className="font-title text-title-md text-light-on-surface">
                  Queue &amp; Patients Skeleton
                </h2>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Exact 56px row-height zero-CLS shimmer for Reception &amp; Patients.
                </p>
              </div>
              <button
                type="button"
                data-testid="toggle-queue-state"
                onClick={() => setQueueLoading((v) => !v)}
                className="shrink-0 whitespace-nowrap px-gutter-sm py-1 rounded border border-light-outline-variant font-mono text-mono-sm text-light-on-surface-variant hover:bg-light-surface-container transition-colors duration-state-change"
              >
                {queueLoading ? 'Show Loaded (0 CLS)' : 'Show Skeleton'}
              </button>
            </div>

            {queueLoading ? (
              <QueueSkeleton rows={4} />
            ) : (
              <div className="border border-light-outline-variant rounded-lg divide-y divide-light-outline-variant overflow-hidden">
                <div className="h-10 px-gutter-md bg-light-surface-container-low flex items-center gap-gutter-md">
                  <span className="font-label text-label-sm text-light-on-surface-variant w-14">
                    Token
                  </span>
                  <span className="font-label text-label-sm text-light-on-surface-variant flex-1">
                    Patient
                  </span>
                  <span className="font-label text-label-sm text-light-on-surface-variant w-20">
                    Status
                  </span>
                  <span className="font-label text-label-sm text-light-on-surface-variant w-16 text-right">
                    Action
                  </span>
                </div>
                {SYNTHETIC_QUEUE_ROWS.map((row) => (
                  <div
                    key={row.token}
                    className="h-14 px-gutter-md flex items-center gap-gutter-md bg-light-surface anim-queue-enter"
                  >
                    <span className="h-6 w-12 rounded-full bg-light-surface-container text-light-on-surface font-mono text-mono-sm tabular-nums flex items-center justify-center shrink-0">
                      {row.token}
                    </span>
                    <div className="flex-1 min-w-0">
                      <p className="font-label text-label-sm text-light-on-surface truncate">
                        {row.name}
                      </p>
                      <p className="font-body text-body-sm text-light-on-surface-variant truncate">
                        {row.meta}
                      </p>
                    </div>
                    <span className="w-20 font-label text-label-sm text-light-on-surface-variant shrink-0">
                      {row.status}
                    </span>
                    <button
                      type="button"
                      className="h-7 px-gutter-sm rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container shrink-0"
                    >
                      Open
                    </button>
                  </div>
                ))}
              </div>
            )}
          </article>
        </section>

        {/* Row 3: 4 Edge & Recovery State Cards */}
        <section className="flex flex-col gap-gutter-md">
          <h2 className="font-title text-title-md text-light-on-surface">
            Edge &amp; Recovery States
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-xl items-stretch">
            <article className="bg-light-surface border border-light-outline-variant rounded-xl overflow-hidden flex flex-col justify-between shadow-card">
              <OfflineHairlineBar offline pendingCount={2} />
              <div className="p-gutter-xl flex flex-col gap-gutter-xs">
                <h3 className="font-title text-title-md text-light-on-surface">
                  Offline Hairline Bar
                </h3>
                <p className="font-body text-body-sm text-light-on-surface-variant text-pretty">
                  28px quiet top bar replaces loud modals so consultations continue uninterrupted
                  without network.
                </p>
              </div>
            </article>

            <LockedFeatureCard
              featureName="Mini Pharmacy"
              description="Enable FEFO batch tracking, e-Rx dispensing, and Schedule H1 logs directly from your clinic workspace."
              requested={pharmacyRequested}
              onRequest={() => setPharmacyRequested(true)}
            />

            <EmptyQueueState />

            <div className="flex flex-col gap-gutter-xs">
              <MicBlockedRecovery
                onRetry={() => setMicStatusNote('Checked browser microphone permission.')}
                onFallback={() => setMicStatusNote('Switched to manual typing & Templates.')}
              />
              {micStatusNote && (
                <p className="font-body text-body-sm text-light-on-surface-variant px-gutter-xs">
                  {micStatusNote}
                </p>
              )}
            </div>
          </div>
        </section>

        {/* Row 4: Admin Live Dock Switchboard + LiveSidebarPreview */}
        <section className="flex flex-col gap-gutter-md">
          <div>
            <h2 className="font-title text-title-md text-light-on-surface">
              Dock Switchboard &amp; Live Sidebar Preview
            </h2>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              100ms tactile pill switches wired to 200ms sidebar preview transitions.
            </p>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-start">
            <div className="lg:col-span-8 grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
              <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md shadow-card">
                <DockToggleSwitch
                  checked={docks.scribe}
                  onChange={(checked) => setDocks((d) => ({ ...d, scribe: checked }))}
                  label="Ambient AI Scribe"
                  description="Plan · 5-min audio wipe"
                />
              </div>
              <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md shadow-card">
                <DockToggleSwitch
                  checked={docks.reception}
                  onChange={(checked) => setDocks((d) => ({ ...d, reception: checked }))}
                  label="Reception Queue"
                  description="Plan · Walk-in tokens"
                />
              </div>
              <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md shadow-card">
                <DockToggleSwitch
                  checked={docks.pharmacy}
                  onChange={(checked) => setDocks((d) => ({ ...d, pharmacy: checked }))}
                  label="Mini Pharmacy"
                  description="7d Trial · FEFO + H1 log"
                  tone="trial"
                />
              </div>
              <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md shadow-card">
                <DockToggleSwitch
                  checked={docks.tv}
                  onChange={(checked) => setDocks((d) => ({ ...d, tv: checked }))}
                  label="Waiting Room TV"
                  description="Requires Reception Queue"
                />
              </div>
            </div>

            <LiveSidebarPreview
              className="lg:col-span-4"
              items={[
                { id: 'consult', label: 'Consult', enabled: docks.scribe, active: true },
                { id: 'reception', label: 'Front Desk', enabled: docks.reception },
                { id: 'pharmacy', label: 'Mini Pharmacy', enabled: docks.pharmacy },
                { id: 'tv', label: 'TV Board', enabled: docks.tv },
                { id: 'patients', label: 'Patients', enabled: true, core: true },
                { id: 'settings', label: 'Settings', enabled: true, core: true },
              ]}
            />
          </div>
        </section>

        {/* Row 5: Admin KPI Skeleton, Table Skeleton, App Boot Loader */}
        <section className="flex flex-col gap-gutter-lg">
          <h2 className="font-title text-title-md text-light-on-surface">
            Zero-CLS Skeletons &amp; Cold Boot
          </h2>

          <AdminKpiSkeleton cards={5} />

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-stretch">
            <div className="lg:col-span-8 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-md shadow-card">
              <div className="flex items-center justify-between">
                <h3 className="font-title text-title-md text-light-on-surface">Table Skeleton</h3>
                <span className="font-mono text-mono-sm text-light-on-surface-variant">
                  56px rows
                </span>
              </div>
              <TableSkeleton rows={3} />
            </div>

            <div className="lg:col-span-4 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col justify-between gap-gutter-md shadow-card">
              <div>
                <h3 className="font-title text-title-md text-light-on-surface">App Cold Boot</h3>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  Minimal centered C mark (&lt;300ms), never a splash spinner.
                </p>
              </div>
              <AppBootLoader fullScreen={false} />
            </div>
          </div>
        </section>

        {/* Row 6: Locked Visual Tokens & Strictly-One-Language Typography Specimen */}
        <section className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-lg shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-gutter-md">
            <div>
              <h2 className="font-title text-title-md text-light-on-surface">
                Locked Visual Tokens &amp; Offline Fonts
              </h2>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Self-hosted Inter, Source Code Pro (tabular-nums), and on-demand Noto Sans
                Devanagari (one language at a time).
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-light-outline-variant p-0.5 bg-light-surface-container-low">
              <button
                type="button"
                onClick={() => void handleLanguageSwitch('en')}
                className={`px-gutter-md py-1 rounded font-label text-label-sm transition-colors duration-state-change ${
                  rxLanguage === 'en'
                    ? 'bg-light-surface text-light-on-surface shadow-card'
                    : 'text-light-on-surface-variant'
                }`}
              >
                English
              </button>
              <button
                type="button"
                onClick={() => void handleLanguageSwitch('hi')}
                className={`px-gutter-md py-1 rounded font-label text-label-sm transition-colors duration-state-change ${
                  rxLanguage === 'hi'
                    ? 'bg-light-surface text-light-on-surface shadow-card'
                    : 'text-light-on-surface-variant'
                }`}
              >
                हिन्दी
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-gutter-sm">
            {LOCKED_SWATCHES.map((swatch) => (
              <div
                key={swatch.name}
                className="border border-light-outline-variant rounded-lg overflow-hidden"
              >
                <div className="h-10 w-full" style={{ backgroundColor: swatch.hex }} />
                <div className="p-gutter-xs bg-light-surface">
                  <p className="font-label text-label-sm text-light-on-surface truncate">
                    {swatch.name}
                  </p>
                  <p className="font-mono text-mono-sm text-light-on-surface-variant">
                    {swatch.hex}
                  </p>
                </div>
              </div>
            ))}
          </div>

          <div
            lang={rxLanguage}
            className="border border-light-outline-variant rounded-lg p-gutter-md bg-light-surface-container-low"
          >
            {rxLanguage === 'en' ? (
              <p className="font-body text-body-md text-light-on-surface">
                Dolo 650 Tab — <span className="font-mono tabular-nums">1-1-1</span> · After food ·{' '}
                <span className="font-mono tabular-nums">5</span> days
              </p>
            ) : (
              <p className="font-devanagari text-devanagari-md text-light-on-surface">
                डोलो 650 टैबलेट — सुबह, दोपहर, रात · भोजन के बाद · 5 दिन
              </p>
            )}
          </div>
        </section>
      </main>
      <SomaKit />
    </div>
  );
}
