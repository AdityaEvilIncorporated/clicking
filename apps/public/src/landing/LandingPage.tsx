import { FileCheck2, MessageCircle, Mic, RotateCcw, Server, ShieldCheck, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  buildWhatsAppDemoHref,
  calculateMonthlyTotal,
  DEMO_SCENARIOS,
  DOCK_OPTIONS,
  formatInr,
  PRICING_TIERS,
} from './demoData';

type DemoPhase = 'ready' | 'extracting';

const DEFAULT_SELECTED_DOCKS = DOCK_OPTIONS.filter((d) => d.defaultEnabled && !d.required).map(
  (d) => d.id,
);

const WAVE_BAR_DELAYS = ['0ms', '140ms', '280ms', '100ms'] as const;

export function LandingPage() {
  const [scenarioIndex, setScenarioIndex] = useState(0);
  const [demoPhase, setDemoPhase] = useState<DemoPhase>('ready');
  const [selectedDocks, setSelectedDocks] = useState<string[]>(DEFAULT_SELECTED_DOCKS);
  const [demoModalOpen, setDemoModalOpen] = useState(false);

  const demoSectionRef = useRef<HTMLDivElement | null>(null);
  const extractionTimerRef = useRef<number | null>(null);

  const currentScenario = DEMO_SCENARIOS[scenarioIndex] ?? DEMO_SCENARIOS[0];
  const monthlyTotal = calculateMonthlyTotal(selectedDocks);

  useEffect(() => {
    return () => {
      if (extractionTimerRef.current !== null) {
        window.clearTimeout(extractionTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!demoModalOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setDemoModalOpen(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [demoModalOpen]);

  function clearExtractionTimer() {
    if (extractionTimerRef.current !== null) {
      window.clearTimeout(extractionTimerRef.current);
      extractionTimerRef.current = null;
    }
  }

  function runSyntheticExtraction(nextIndex: number) {
    clearExtractionTimer();
    setScenarioIndex(nextIndex);

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      setDemoPhase('ready');
      return;
    }

    setDemoPhase('extracting');
    extractionTimerRef.current = window.setTimeout(() => {
      setDemoPhase('ready');
      extractionTimerRef.current = null;
    }, 900);
  }

  function handleTryDemo() {
    demoSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const nextIndex = (scenarioIndex + 1) % DEMO_SCENARIOS.length;
    runSyntheticExtraction(nextIndex);
  }

  function toggleDock(dockId: string) {
    setSelectedDocks((prev) =>
      prev.includes(dockId) ? prev.filter((id) => id !== dockId) : [...prev, dockId],
    );
  }

  const whatsappHref = buildWhatsAppDemoHref(selectedDocks);

  return (
    <div className="min-h-screen bg-light-background text-light-on-background font-body flex flex-col">
      {/* Minimalist Public Header */}
      <header className="h-[60px] bg-light-surface border-b border-light-outline-variant px-gutter-lg sm:px-gutter-xl flex items-center justify-between gap-gutter-sm sticky top-0 z-20">
        <a href="/" className="flex items-center gap-gutter-sm shrink-0">
          <span
            aria-hidden="true"
            className="w-8 h-8 rounded bg-light-primary text-light-on-primary flex items-center justify-center font-headline text-label-lg"
          >
            C
          </span>
          <span className="font-title text-title-md text-light-on-surface">Clinic OS</span>
        </a>

        <nav aria-label="Primary" className="flex items-center gap-gutter-md sm:gap-gutter-lg">
          <a
            href="#pricing"
            className="hidden sm:inline-flex font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface transition-colors duration-state-change"
          >
            Pricing
          </a>
          <a
            href="#privacy"
            className="hidden sm:inline-flex font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface transition-colors duration-state-change"
          >
            Privacy
          </a>
          <button
            type="button"
            onClick={() => setDemoModalOpen(true)}
            className="min-h-[40px] px-gutter-md rounded bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm whitespace-nowrap transition-colors duration-state-change"
          >
            Book WhatsApp Demo
          </button>
        </nav>
      </header>

      <main className="flex-1 max-w-6xl mx-auto w-full px-gutter-lg sm:px-gutter-xl py-section flex flex-col gap-section">
        {/* Spacious Hero + Interactive Synthetic Hinglish-to-Rx Demo */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-center">
          <div className="lg:col-span-6 flex flex-col gap-gutter-lg">
            <h1 className="font-headline text-display-lg-mobile sm:text-display-lg text-light-on-surface">
              Talk naturally. Prescription printed &amp; on WhatsApp in 10 seconds.
            </h1>
            <p className="font-body text-body-md text-light-on-surface-variant">
              Calm, modular clinic software built for Indian OPD doctors. No hospital ERP
              bloat—enable only the docks your clinic needs.
            </p>
            <div className="flex flex-wrap items-center gap-gutter-md">
              <button
                type="button"
                onClick={handleTryDemo}
                className="min-h-[48px] px-gutter-xl rounded bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg transition-colors duration-state-change"
              >
                Try Live Hinglish Demo
              </button>
              <span className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                Starts at ₹1,499/mo · 3-min setup
              </span>
            </div>
          </div>

          <div
            ref={demoSectionRef}
            aria-label="Interactive synthetic Hinglish to prescription preview"
            className="lg:col-span-6 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg sm:p-gutter-xl flex flex-col gap-gutter-md shadow-card"
          >
            {/* Scenario Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
              <div
                role="tablist"
                aria-label="Synthetic demo scenarios"
                className="inline-flex flex-wrap rounded bg-light-surface-container p-gutter-xs gap-gutter-xs"
              >
                {DEMO_SCENARIOS.map((scenario, idx) => {
                  const selected = idx === scenarioIndex;
                  return (
                    <button
                      key={scenario.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => runSyntheticExtraction(idx)}
                      className={`px-gutter-sm py-1.5 rounded-sm font-label text-label-sm transition-colors duration-state-change ${
                        selected
                          ? 'bg-light-surface text-light-on-surface shadow-card'
                          : 'text-light-on-surface-variant hover:text-light-on-surface'
                      }`}
                    >
                      {scenario.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => runSyntheticExtraction(scenarioIndex)}
                className="inline-flex items-center gap-1 min-h-[32px] px-gutter-sm rounded font-label text-label-sm text-light-primary hover:bg-light-primary-container/40 transition-colors duration-state-change"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Replay
              </button>
            </div>

            {/* Spoken Hinglish Input Bubble */}
            <div className="p-gutter-md rounded bg-ai-indigo-soft border border-ai-indigo/20 flex items-start gap-gutter-sm">
              <Mic className="w-5 h-5 text-ai-indigo mt-0.5 shrink-0" aria-hidden="true" />
              <div className="flex flex-col gap-gutter-xs min-w-0">
                <p className="font-body text-body-sm text-light-on-surface">
                  {currentScenario ? currentScenario.transcript : ''}
                </p>
                {demoPhase === 'extracting' ? (
                  <div className="flex items-center gap-2 text-ai-indigo" aria-live="polite">
                    <span className="inline-flex items-center gap-0.5 h-3" aria-hidden="true">
                      {WAVE_BAR_DELAYS.map((delay) => (
                        <span
                          key={delay}
                          className="w-0.5 h-3 rounded-full bg-ai-indigo anim-wave"
                          style={{ animationDelay: delay }}
                        />
                      ))}
                    </span>
                    <span className="font-label text-label-sm">Extracting spoken details…</span>
                  </div>
                ) : null}
              </div>
            </div>

            {/* Extracted Prescription Preview */}
            {demoPhase === 'extracting' ? (
              <div
                aria-hidden="true"
                className="border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-sm"
              >
                <div className="h-5 w-40 rounded bg-light-surface-container shimmer-box" />
                <div className="h-4 w-full rounded bg-light-surface-container shimmer-box" />
                <div className="h-4 w-5/6 rounded bg-light-surface-container shimmer-box" />
              </div>
            ) : currentScenario ? (
              <div
                key={currentScenario.id}
                aria-live="polite"
                className="border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-sm anim-surface-enter"
              >
                <div className="flex flex-wrap items-center justify-between gap-gutter-xs border-b border-light-outline-variant pb-gutter-sm">
                  <span className="font-label text-label-lg text-light-on-surface">
                    {currentScenario.patientLabel}
                  </span>
                  <span className="font-label text-label-sm text-safety-green">Ready to Print</span>
                </div>
                <ol className="font-body text-body-sm text-light-on-surface flex flex-col gap-gutter-xs tabular-nums">
                  {currentScenario.medications.map((med, idx) => (
                    <li key={med.brand}>
                      <strong>
                        {idx + 1}. {med.brand}
                      </strong>{' '}
                      ({med.genericSalt}) · {med.schedule} · {med.timing} · {med.duration}
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}

            <p className="font-body text-body-sm text-light-on-surface-variant">
              Synthetic preview only — runs locally with zero audio recorded or uploaded.
            </p>
          </div>
        </section>

        {/* Toggle Only What You Need Configurator */}
        <section
          aria-labelledby="configurator-heading"
          className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg sm:p-gutter-xl flex flex-col gap-gutter-lg shadow-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-gutter-md">
            <div>
              <h2
                id="configurator-heading"
                className="font-headline text-headline-md text-light-on-surface"
              >
                Toggle Only What You Need
              </h2>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Start as a solo doctor, dock Reception, Pharmacy, or Lab later.
              </p>
            </div>
            <span
              data-testid="calc-price"
              className="font-headline text-headline-md text-light-primary tabular-nums"
            >
              {formatInr(monthlyTotal)} / mo
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-gutter-sm">
            {DOCK_OPTIONS.map((dock) => {
              const checked = dock.required ? true : selectedDocks.includes(dock.id);
              return (
                <label
                  key={dock.id}
                  className={`min-h-[48px] p-gutter-md rounded border flex items-center gap-gutter-sm transition-colors duration-state-change ${
                    dock.required ? 'cursor-default' : 'cursor-pointer'
                  } ${
                    checked
                      ? 'border-light-primary bg-light-primary-container/30'
                      : 'border-light-outline-variant hover:border-light-outline'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={dock.required}
                    onChange={() => {
                      if (!dock.required) {
                        toggleDock(dock.id);
                      }
                    }}
                    className="w-4 h-4 rounded accent-clinical-teal text-light-primary shrink-0"
                  />
                  <span className="font-label text-label-sm text-light-on-surface flex-1">
                    {dock.label}
                  </span>
                  {!dock.required ? (
                    <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                      +{formatInr(dock.monthlyPriceInr)}
                    </span>
                  ) : null}
                </label>
              );
            })}
          </div>
        </section>

        {/* Privacy Strip */}
        <section
          id="privacy"
          aria-label="Privacy commitments"
          className="flex flex-col gap-gutter-md"
        >
          <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md">
            <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-xs shadow-card">
              <ShieldCheck className="w-5 h-5 text-light-primary" aria-hidden="true" />
              <h3 className="font-title text-title-md text-light-on-surface mt-gutter-xs">
                5-Min Audio Auto-Wipe
              </h3>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Consultation audio is processed and permanently deleted within 5 minutes.
              </p>
            </div>
            <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-xs shadow-card">
              <Server className="w-5 h-5 text-light-primary" aria-hidden="true" />
              <h3 className="font-title text-title-md text-light-on-surface mt-gutter-xs">
                Mumbai (India) Hosted
              </h3>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                100% India data residency, DPDP aligned, encrypted at rest.
              </p>
            </div>
            <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-xs shadow-card">
              <FileCheck2 className="w-5 h-5 text-light-primary" aria-hidden="true" />
              <h3 className="font-title text-title-md text-light-on-surface mt-gutter-xs">
                Doctor Always Approves
              </h3>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                AI never signs or sends a prescription without your 1-click sign-off.
              </p>
            </div>
          </div>

          <div className="flex justify-end">
            <a
              href="/p/privacy/arogya-care"
              className="font-label text-label-sm text-light-primary hover:underline"
            >
              Preview Patient Privacy Card
            </a>
          </div>
        </section>

        {/* Clear ₹/mo Pricing */}
        <section
          id="pricing"
          aria-label="Monthly pricing plans"
          className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md tabular-nums"
        >
          {PRICING_TIERS.map((tier) => (
            <div
              key={tier.id}
              className={`bg-light-surface rounded-lg p-gutter-xl flex flex-col gap-gutter-sm shadow-card ${
                tier.highlighted
                  ? 'border-2 border-light-primary'
                  : 'border border-light-outline-variant'
              }`}
            >
              <h3
                className={`font-title text-title-md ${
                  tier.highlighted ? 'text-light-primary' : 'text-light-on-surface'
                }`}
              >
                {tier.name}
              </h3>
              <p className="font-headline text-headline-lg text-light-on-surface">
                {formatInr(tier.monthlyPriceInr)}
                <span className="font-body text-body-sm text-light-on-surface-variant">/mo</span>
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">{tier.summary}</p>
            </div>
          ))}
        </section>
      </main>

      <footer className="border-t border-light-outline-variant bg-light-surface">
        <div className="max-w-6xl mx-auto px-gutter-lg sm:px-gutter-xl py-gutter-lg flex flex-wrap items-center justify-between gap-gutter-sm text-body-sm text-light-on-surface-variant">
          <span>Clinic OS · Synthetic demo data only · No patient data stored</span>
          <a
            href="/p/privacy/arogya-care"
            className="font-label text-label-sm text-light-primary hover:underline"
          >
            Patient Privacy Notice
          </a>
        </div>
      </footer>

      {/* Lightweight WhatsApp Demo Dialog (zero backend calls, zero hardcoded phone) */}
      {demoModalOpen ? (
        <div
          className="fixed inset-0 z-30 bg-obsidian/40 flex items-center justify-center p-gutter-lg"
          onClick={() => setDemoModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="demo-dialog-title"
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-md bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-md anim-surface-enter"
          >
            <div className="flex items-start justify-between gap-gutter-sm">
              <h2
                id="demo-dialog-title"
                className="font-headline text-headline-md text-light-on-surface"
              >
                Book WhatsApp Demo
              </h2>
              <button
                type="button"
                aria-label="Close dialog"
                onClick={() => setDemoModalOpen(false)}
                className="min-w-[36px] min-h-[36px] -mr-2 -mt-2 rounded flex items-center justify-center text-light-on-surface-variant hover:bg-light-surface-container"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Open WhatsApp with your selected configuration pre-filled to request a 10-minute
              walkthrough. No credit card or real patient data needed.
            </p>
            <div className="rounded-lg bg-light-surface-container-low border border-light-outline-variant p-gutter-md flex items-center justify-between gap-gutter-sm tabular-nums">
              <span className="font-label text-label-sm text-light-on-surface">
                Estimated setup
              </span>
              <span className="font-title text-title-md text-light-primary">
                {formatInr(monthlyTotal)} / mo
              </span>
            </div>
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[44px] w-full rounded bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg inline-flex items-center justify-center gap-2 transition-colors duration-state-change"
            >
              <MessageCircle className="w-4 h-4" aria-hidden="true" />
              Continue to WhatsApp
            </a>
          </div>
        </div>
      ) : null}
    </div>
  );
}
