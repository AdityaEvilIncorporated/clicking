import type { Language } from '@clinic-os/schemas';
import { loadDevanagariFont } from '@clinic-os/ui';
import { FileCheck2, MicOff, Printer, Server, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatClinicNameFromSlug, PRIVACY_COPY, type PrivacyPoint } from './format';

export interface PrivacyCardPageProps {
  slug: string;
  /** Optional initial language override for SSR / testing. */
  initialLanguage?: Language;
}

function PointIcon({ id }: { id: PrivacyPoint['id'] }) {
  const iconClass = 'w-5 h-5 text-light-primary shrink-0';
  switch (id) {
    case 'audio':
      return <MicOff className={iconClass} aria-hidden="true" />;
    case 'residency':
      return <Server className={iconClass} aria-hidden="true" />;
    case 'doctor':
      return <FileCheck2 className={iconClass} aria-hidden="true" />;
    case 'rights':
      return <ShieldCheck className={iconClass} aria-hidden="true" />;
  }
}

export function PrivacyCardPage({ slug, initialLanguage = 'en' }: PrivacyCardPageProps) {
  const [language, setLanguage] = useState<Language>(initialLanguage);

  const clinicName = formatClinicNameFromSlug(slug);
  const copy = PRIVACY_COPY[language];
  const fontClass = language === 'hi' ? 'font-devanagari' : 'font-body';

  useEffect(() => {
    if (language === 'hi') {
      void loadDevanagariFont();
    }
  }, [language]);

  function handleLanguageChange(next: Language) {
    setLanguage(next);
    if (next === 'hi') {
      void loadDevanagariFont();
    }
  }

  return (
    <div
      lang={language}
      className={`min-h-screen bg-light-background text-light-on-background ${fontClass} flex flex-col max-w-[390px] mx-auto sm:border-x sm:border-light-outline-variant print:border-0 print:max-w-none print:bg-light-surface`}
    >
      {/* Top Bar with Single-Language EN / हिन्दी Segmented Toggle */}
      <header className="h-[52px] bg-light-surface border-b border-light-outline-variant px-gutter-lg flex items-center justify-between gap-gutter-sm sticky top-0 z-20 print:static">
        <span className="font-title text-title-md text-light-on-surface truncate">
          {clinicName}
        </span>

        <div
          role="group"
          aria-label={copy.languageLabel}
          className="inline-flex rounded bg-light-surface-container p-gutter-xs shrink-0 print:hidden"
        >
          <button
            type="button"
            aria-pressed={language === 'en'}
            onClick={() => handleLanguageChange('en')}
            className={`min-h-[32px] px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm whitespace-nowrap transition-colors duration-state-change ${
              language === 'en'
                ? 'bg-light-surface text-light-on-surface shadow-card'
                : 'text-light-on-surface-variant hover:text-light-on-surface'
            }`}
          >
            EN
          </button>
          <button
            type="button"
            aria-pressed={language === 'hi'}
            onClick={() => handleLanguageChange('hi')}
            className={`min-h-[32px] px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm whitespace-nowrap transition-colors duration-state-change ${
              language === 'hi'
                ? 'bg-light-surface text-light-on-surface shadow-card'
                : 'text-light-on-surface-variant hover:text-light-on-surface'
            }`}
          >
            हिन्दी
          </button>
        </div>
      </header>

      {/* Printable Single-Language Desk Consent Card */}
      <main className="flex-1 p-gutter-lg flex flex-col justify-center gap-gutter-lg">
        <article className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-lg shadow-card print:shadow-none">
          <div className="border-b border-light-outline-variant pb-gutter-md flex flex-col gap-gutter-xs">
            <h1 className="font-headline text-headline-md text-light-on-surface">{copy.title}</h1>
            <p
              className={`text-light-on-surface-variant ${
                language === 'hi' ? 'text-devanagari-sm' : 'text-body-sm'
              }`}
            >
              {copy.subtitle}
            </p>
          </div>

          <ul className="flex flex-col gap-gutter-md">
            {copy.points.map((point) => (
              <li key={point.id} className="flex items-start gap-gutter-md">
                <span className="mt-0.5 w-8 h-8 rounded-lg bg-light-primary-container/50 flex items-center justify-center shrink-0">
                  <PointIcon id={point.id} />
                </span>
                <p
                  className={`text-light-on-surface pt-1 ${
                    language === 'hi' ? 'text-devanagari-md' : 'text-body-sm'
                  }`}
                >
                  {point.text}
                </p>
              </li>
            ))}
          </ul>
        </article>

        <button
          type="button"
          onClick={() => window.print()}
          className="min-h-[44px] w-full rounded-lg bg-light-surface border border-light-outline-variant hover:bg-light-surface-container text-light-on-surface font-label text-label-sm inline-flex items-center justify-center gap-2 transition-colors duration-state-change print:hidden"
        >
          <Printer className="w-4 h-4" aria-hidden="true" />
          {copy.printNotice}
        </button>
      </main>

      <footer className="px-gutter-lg py-gutter-md text-center print:hidden">
        <a
          href="/"
          className="font-label text-label-sm text-light-on-surface-variant hover:text-light-primary transition-colors duration-state-change"
        >
          {copy.footerBrand}
        </a>
      </footer>
    </div>
  );
}
