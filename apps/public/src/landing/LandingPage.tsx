import { Choice, Dialog, FilledButton, Logo, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import { FOCUS, LINK, Offline } from '../shared/ui';
import { DEMO_SCENARIOS, WHATSAPP_DEMO_HREF } from './demoData';

/* Only what works today is named here (T-106). No prices (D-043, docs/DESIGN.md). */
const FEATURES = [
  [
    'Front desk and tokens',
    'Give a token, take QR check-ins, call the next patient and show it on the waiting room TV.',
  ],
  ['Appointments', 'Patients book a time online.'],
  ['Patient records', 'Visits and vitals for each patient, in one place.'],
  ['Prescriptions', 'Write, approve, print on your letterhead and send the link on WhatsApp.'],
  ['Billing', 'GST bills, cash and UPI, refunds and day closing.'],
] as const;

const DATA_PROMISES = [
  ['Records stay in India', 'They are stored in Mumbai.'],
  ['The doctor approves', 'No prescription is printed or sent without the doctor’s approval.'],
] as const;

const WRAP = 'mx-auto w-full max-w-[1160px] px-6';
const H2 = 'mb-6 font-soma-head text-soma-title';

function Rows({ rows }: { rows: ReadonlyArray<readonly [string, string]> }) {
  return (
    <dl>
      {rows.map(([name, text]) => (
        <div key={name} className="flex flex-wrap gap-x-8 pb-4">
          <dt className="flex-[1_1_220px] font-semibold">{name}</dt>
          <dd className="flex-[2_1_320px] text-soma-muted">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

export function LandingPage() {
  const [scenarioId, setScenarioId] = useState<string>(DEMO_SCENARIOS[0]?.id ?? '');
  const [dialogOpen, setDialogOpen] = useState(false);
  const sample = DEMO_SCENARIOS.find((s) => s.id === scenarioId) ?? DEMO_SCENARIOS[0];
  const openDialog = () => setDialogOpen(true);

  return (
    <div className="flex min-h-screen flex-col bg-white font-soma text-soma-lg text-soma-ink">
      <Offline />
      <div className="bg-soma-wash">
        <header
          className={`${WRAP} flex min-h-[72px] flex-wrap items-center justify-between gap-x-6`}
        >
          <a href="/" aria-label="Soma home" className={FOCUS}>
            <Logo size={32} />
          </a>
          <nav aria-label="Primary" className="flex flex-wrap gap-x-6">
            <a href="#features" className={LINK}>
              Features
            </a>
            <a href="#pricing" className={LINK}>
              Pricing
            </a>
            <a href="#privacy" className={LINK}>
              Privacy
            </a>
          </nav>
        </header>

        <section className={`${WRAP} flex flex-wrap items-center gap-x-16 gap-y-10 py-10 md:py-16`}>
          <div className="min-w-0 flex-[1_1_320px]">
            <h1 className="mb-5 font-soma-head text-[40px] font-bold leading-[1.05] md:text-[56px]">
              Clinic management and record keeping for small clinics
            </h1>
            <p className="mb-7 max-w-[36ch] text-[20px] leading-normal">
              Soma runs your front desk, records, prescriptions and bills.
            </p>
            <FilledButton className="min-h-[52px] px-6" onClick={openDialog}>
              Book a demo
            </FilledButton>
          </div>

          <div className="min-w-0 flex-[1_1_320px]">
            <Choice
              label="Sample prescription"
              options={DEMO_SCENARIOS.map((s) => ({ value: s.id, label: s.label }))}
              value={scenarioId}
              onChange={setScenarioId}
              className="mb-4"
            />
            {sample ? (
              <div key={sample.id} className="soma-in bg-white p-6 tabular-nums">
                <p className="pb-3">
                  <strong className="font-soma-head">Arogya Care Clinic</strong>
                  <br />
                  {sample.patientLabel}
                </p>
                <ol>
                  {sample.medications.map((med, i) => (
                    <li
                      key={med.brand}
                      className="flex flex-wrap justify-between gap-x-4 border-t border-soma-row py-3"
                    >
                      <span>
                        <strong className="font-semibold">
                          {i + 1}. {med.brand}
                        </strong>
                        <span className="block text-soma-sm text-soma-muted">
                          {med.genericSalt}
                        </span>
                      </span>
                      <span>
                        {med.schedule}, {med.timing.toLowerCase()}, {med.duration}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}
            <p className="pt-3 text-soma-sm text-soma-muted">Made-up patient and medicines.</p>
          </div>
        </section>
      </div>

      <main className="flex-1">
        <section id="features" className={`${WRAP} py-10 md:py-16`}>
          <h2 className={H2}>What Soma does</h2>
          <Rows rows={FEATURES} />
        </section>

        <section id="privacy" className={`${WRAP} pb-10 md:pb-16`}>
          <h2 className={H2}>Patient data</h2>
          <Rows rows={DATA_PROMISES} />
          <a href="/p/privacy/arogya-care" className={LINK}>
            See the patient privacy card
          </a>
        </section>

        <section id="pricing" className="bg-soma-band">
          <div
            className={`${WRAP} flex flex-wrap items-center justify-between gap-x-10 gap-y-5 py-10 md:py-16`}
          >
            <div>
              <h2 className="font-soma-head text-soma-title">Contact us for pricing</h2>
              <p>Each clinic gets a price for the features it uses.</p>
            </div>
            <WordAction onClick={openDialog}>Contact us</WordAction>
          </div>
        </section>
      </main>

      <footer className={`${WRAP} flex flex-wrap items-center justify-between gap-4 py-8`}>
        <span>
          <Logo size={24} /> <span className="text-soma-sm text-soma-muted">by AnAtom</span>
        </span>
        <a href="/p/privacy/arogya-care" className={LINK}>
          Patient Privacy Notice
        </a>
      </footer>

      <Dialog
        open={dialogOpen}
        title="Contact us on WhatsApp"
        onClose={() => setDialogOpen(false)}
        actions={
          <>
            <WordAction onClick={() => setDialogOpen(false)}>Close</WordAction>
            <a href={WHATSAPP_DEMO_HREF} target="_blank" rel="noopener noreferrer" className={LINK}>
              Continue to WhatsApp
            </a>
          </>
        }
      >
        We open WhatsApp with a short message asking for a demo and pricing. Do not add patient
        details.
      </Dialog>
    </div>
  );
}
