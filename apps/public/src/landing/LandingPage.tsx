import {
  Choice,
  Dialog,
  Field,
  FilledButton,
  Logo,
  MessageLine,
  SelectField,
  WordAction,
} from '@clinic-os/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { LEGAL_PAGES } from '../legal/pages';
import {
  isPublished,
  publishedImage,
  publishedText,
  usePublishedPage,
  useSiteContent,
  type Block,
  type PageText,
  type SiteContent,
} from '../shared/content';
import { RichBlocks } from '../shared/RichBlocks';
import { FOCUS, LINK, Offline } from '../shared/ui';
import { BUILT_IN_TEXT, FEATURES, PATIENT_DATA, PRICING, type Row } from './builtIn';
import { DEMO_SCENARIOS, whatsappDemoHref } from './demoData';

const WRAP = 'mx-auto w-full max-w-[1160px] px-6';
const H2 = 'mb-6 font-soma-head text-soma-title';

function Rows({ rows }: { rows: readonly Row[] }) {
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

/** The rows of a page written as "small heading, paragraph, ..." , else null. */
export function rowsOf(body: Block[]): Row[] | null {
  const rows: Row[] = [];
  for (let i = 0; i < body.length; i += 2) {
    const name = body[i];
    const line = body[i + 1];
    if (name?.type !== 'heading' || line?.type !== 'paragraph') return null;
    if (line.content.some((s) => s.href || s.bold)) return null;
    rows.push([name.text, line.content.map((s) => s.text).join('')]);
  }
  return rows;
}

function Section({ page, builtIn }: { page: PageText | null; builtIn: typeof FEATURES }) {
  const rows = page ? rowsOf(page.body) : builtIn.rows;
  return (
    <>
      <h2 className={H2}>{page?.title ?? builtIn.title}</h2>
      {rows ? <Rows rows={rows} /> : <RichBlocks blocks={page?.body ?? []} />}
    </>
  );
}

/** The published logo, else the wordmark. */
function Brand({ site, size }: { site: SiteContent | null; size: number }) {
  const logo = publishedImage(site, 'brand.logo_light');
  return logo ? (
    <img
      src={logo.url}
      alt="Soma"
      width={Math.round((size * logo.width) / logo.height)}
      height={size}
      className="inline-block max-w-[200px] object-contain align-middle"
    />
  ) : (
    <Logo size={size} />
  );
}

/** The search title and description, once someone has published their own. */
function useSearchText(title: string | null, description: string | null) {
  useEffect(() => {
    if (title) document.title = title;
    if (description) {
      document.querySelector('meta[name="description"]')?.setAttribute('content', description);
    }
  }, [title, description]);
}

export function LandingPage({ initialContent }: { initialContent?: SiteContent } = {}) {
  const site = useSiteContent('en', initialContent);
  const word = (key: keyof typeof BUILT_IN_TEXT) => publishedText(site, key) ?? BUILT_IN_TEXT[key];
  const features = usePublishedPage(site, 'page.features');
  const patientData = usePublishedPage(site, 'page.home_sections');
  const pricing = usePublishedPage(site, 'page.pricing');
  useSearchText(
    publishedText(site, 'site.search_title'),
    publishedText(site, 'site.search_description'),
  );
  const phone = publishedText(site, 'contact.phone');
  const email = publishedText(site, 'contact.email');
  const address = publishedText(site, 'contact.address');
  const hours = publishedText(site, 'contact.hours');
  const legal = LEGAL_PAGES.filter((p) => isPublished(site, p.key));
  const [scenarioId, setScenarioId] = useState<string>(DEMO_SCENARIOS[0]?.id ?? '');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [contactName, setContactName] = useState('');
  const [contactClinic, setContactClinic] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactCategory, setContactCategory] = useState<'demo' | 'pricing' | 'general'>('demo');
  const [contactMessage, setContactMessage] = useState('');
  const [contactWebsite, setContactWebsite] = useState('');
  const [contactBusy, setContactBusy] = useState(false);
  const [contactError, setContactError] = useState<string | null>(null);
  const [contactSent, setContactSent] = useState(false);
  const sample = DEMO_SCENARIOS.find((s) => s.id === scenarioId) ?? DEMO_SCENARIOS[0];
  const openDialog = () => {
    setContactError(null);
    setContactSent(false);
    setDialogOpen(true);
  };
  const closeDialog = () => setDialogOpen(false);
  const resetContactForm = () => {
    setContactName('');
    setContactClinic('');
    setContactPhone('');
    setContactEmail('');
    setContactCategory('demo');
    setContactMessage('');
    setContactWebsite('');
    setContactError(null);
    setContactSent(false);
  };

  async function submitContact(e: FormEvent) {
    e.preventDefault();
    if (!contactName.trim()) {
      setContactError('Enter your name.');
      return;
    }
    if (!contactPhone.trim() && !contactEmail.trim()) {
      setContactError('Enter a phone number or email address.');
      return;
    }
    if (!contactMessage.trim()) {
      setContactError('Enter a short message.');
      return;
    }
    setContactBusy(true);
    setContactError(null);
    try {
      const res = await fetch('/api/public/contact', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: contactName.trim(),
          clinic_name: contactClinic.trim() || undefined,
          phone: contactPhone.trim() || undefined,
          email: contactEmail.trim() || undefined,
          category: contactCategory,
          message: contactMessage.trim(),
          website: contactWebsite || undefined,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !body.ok) {
        setContactError(body.error ?? 'Could not send your message. Please try again.');
        return;
      }
      setContactSent(true);
    } catch {
      setContactError('Network error. Please try again.');
    } finally {
      setContactBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-white font-soma text-soma-lg text-soma-ink">
      <Offline />
      <div className="bg-soma-wash">
        <header
          className={`${WRAP} flex min-h-[72px] flex-wrap items-center justify-between gap-x-6`}
        >
          <a href="/" aria-label="Soma home" className={FOCUS}>
            <Brand site={site} size={32} />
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
              {word('home.headline')}
            </h1>
            <p className="mb-7 max-w-[36ch] text-[20px] leading-normal">{word('home.intro')}</p>
            <FilledButton className="min-h-[52px] px-6" onClick={openDialog}>
              {word('home.button')}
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
          <Section page={features} builtIn={FEATURES} />
        </section>

        <section id="privacy" className={`${WRAP} pb-10 md:pb-16`}>
          <Section page={patientData} builtIn={PATIENT_DATA} />
          <a href="/p/privacy/arogya-care" className={LINK}>
            See the patient privacy card
          </a>
        </section>

        <section id="pricing" className="bg-soma-band">
          <div
            className={`${WRAP} flex flex-wrap items-center justify-between gap-x-10 gap-y-5 py-10 md:py-16`}
          >
            <div>
              <h2 className="font-soma-head text-soma-title">{pricing?.title ?? PRICING.title}</h2>
              {pricing ? <RichBlocks blocks={pricing.body} /> : <p>{PRICING.text}</p>}
            </div>
            <WordAction onClick={openDialog}>Contact us</WordAction>
          </div>
        </section>
      </main>

      <footer className={`${WRAP} flex flex-col gap-4 py-8`}>
        {(email || phone || address || hours) && (
          <address className="text-soma-sm not-italic text-soma-muted">
            {email && (
              <a href={`mailto:${email}`} className={`${LINK} mr-6`}>
                {email}
              </a>
            )}
            {phone && (
              <a href={`tel:${phone.replace(/[^\d+]/g, '')}`} className={`${LINK} mr-6`}>
                {phone}
              </a>
            )}
            {address && <span className="block">{address}</span>}
            {hours && <span className="block">{hours}</span>}
          </address>
        )}
        {legal.length > 0 && (
          <nav aria-label="Legal" className="flex flex-wrap gap-x-6">
            {legal.map((p) => (
              <a key={p.name} href={`/legal/${p.name}`} className={LINK}>
                {p.label}
              </a>
            ))}
          </nav>
        )}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <span>
            <Brand site={site} size={24} />{' '}
            <span className="text-soma-sm text-soma-muted">by {word('brand.company_name')}</span>
          </span>
          <a href="/p/privacy/arogya-care" className={LINK}>
            Patient Privacy Notice
          </a>
        </div>
      </footer>

      <Dialog
        open={dialogOpen}
        title={word('demo.headline')}
        onClose={closeDialog}
        actions={
          contactSent ? (
            <>
              <WordAction onClick={resetContactForm}>Send another</WordAction>
              <FilledButton onClick={closeDialog}>Close</FilledButton>
            </>
          ) : (
            <>
              {phone && (
                <a
                  href={whatsappDemoHref(phone)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`${LINK} mr-auto`}
                >
                  Message on WhatsApp
                </a>
              )}
              <WordAction disabled={contactBusy} onClick={closeDialog}>
                Close
              </WordAction>
              <FilledButton
                type="submit"
                form="landing-contact-form"
                busy={contactBusy}
                busyLabel="Sending…"
              >
                Send message
              </FilledButton>
            </>
          )
        }
      >
        {contactSent ? (
          <MessageLine tone="info" lead="Message sent.">
            Thank you — our team will reach out shortly.
          </MessageLine>
        ) : (
          <form
            id="landing-contact-form"
            onSubmit={(e) => void submitContact(e)}
            className="flex flex-col gap-3"
          >
            <p className="text-soma-sm text-soma-muted">{word('demo.intro')}</p>
            <Field
              label="Your name"
              name="name"
              required
              maxLength={120}
              value={contactName}
              onChange={(e) => {
                setContactName(e.target.value);
                setContactError(null);
              }}
              placeholder="e.g. Dr. Ananya Sharma"
            />
            <Field
              label="Clinic name (optional)"
              name="clinic_name"
              maxLength={160}
              value={contactClinic}
              onChange={(e) => setContactClinic(e.target.value)}
              placeholder="e.g. Care Clinic"
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label="Phone number"
                name="phone"
                type="tel"
                inputMode="tel"
                maxLength={32}
                value={contactPhone}
                onChange={(e) => {
                  setContactPhone(e.target.value);
                  setContactError(null);
                }}
                placeholder="+91 98…"
              />
              <Field
                label="Email"
                name="email"
                type="email"
                maxLength={160}
                value={contactEmail}
                onChange={(e) => {
                  setContactEmail(e.target.value);
                  setContactError(null);
                }}
                placeholder="you@clinic.in"
              />
            </div>
            <SelectField
              label="Topic"
              name="category"
              value={contactCategory}
              onChange={(e) => setContactCategory(e.target.value as 'demo' | 'pricing' | 'general')}
            >
              <option value="demo">Book a demo</option>
              <option value="pricing">Pricing enquiry</option>
              <option value="general">General question</option>
            </SelectField>
            <div className="min-w-0 font-soma">
              <label
                htmlFor="landing-contact-message"
                className="block text-soma-sm text-soma-muted"
              >
                Message
              </label>
              <textarea
                id="landing-contact-message"
                name="message"
                required
                rows={3}
                maxLength={2000}
                value={contactMessage}
                onChange={(e) => {
                  setContactMessage(e.target.value);
                  setContactError(null);
                }}
                placeholder="Tell us what you would like to know."
                className="w-full rounded-none border-0 border-b border-soma-field bg-transparent py-2 font-soma text-soma-lg text-soma-ink placeholder:text-soma-muted focus:border-soma-pen focus:outline-none focus:shadow-[0_2px_0_#1D3FA8]"
              />
            </div>
            {/* Hidden honeypot for spam bots */}
            <input
              type="text"
              name="website"
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              value={contactWebsite}
              onChange={(e) => setContactWebsite(e.target.value)}
              className="hidden"
            />
            {contactError && <MessageLine tone="danger" lead={contactError} />}
          </form>
        )}
      </Dialog>
    </div>
  );
}
