import { Choice, Dialog, FilledButton, Logo, WordAction } from '@clinic-os/ui';
import { useEffect, useState } from 'react';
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
        onClose={() => setDialogOpen(false)}
        actions={
          <>
            <WordAction onClick={() => setDialogOpen(false)}>Close</WordAction>
            <a
              href={whatsappDemoHref(phone)}
              target="_blank"
              rel="noopener noreferrer"
              className={LINK}
            >
              Continue to WhatsApp
            </a>
          </>
        }
      >
        {word('demo.intro')}
      </Dialog>
    </div>
  );
}
