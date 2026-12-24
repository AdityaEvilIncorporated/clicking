import type { Language } from '@clinic-os/schemas';
import { FilledButton } from '@clinic-os/ui';
import { useState } from 'react';
import { ClinicBand, LanguageWords, LINK, Offline, PAGE, TITLE } from '../shared/ui';
import { formatClinicNameFromSlug, PRIVACY_COPY } from './format';

export interface PrivacyCardPageProps {
  slug: string;
  /** Optional initial language override for SSR / testing. */
  initialLanguage?: Language;
}

export function PrivacyCardPage({ slug, initialLanguage = 'en' }: PrivacyCardPageProps) {
  const [language, setLanguage] = useState<Language>(initialLanguage);

  const clinicName = formatClinicNameFromSlug(slug);
  const copy = PRIVACY_COPY[language];

  return (
    <div lang={language} className={`${PAGE} print:max-w-none`}>
      <ClinicBand name={clinicName}>
        <LanguageWords label={copy.languageLabel} language={language} onChange={setLanguage} />
      </ClinicBand>
      <Offline language={language} />

      <main className="flex flex-1 flex-col gap-4 p-5">
        <h1 className={TITLE}>{copy.title}</h1>
        <p className="text-soma-muted">{copy.subtitle}</p>
        <ul>
          {copy.points.map((point) => (
            <li key={point.id} className="border-t border-soma-field/40 py-3">
              {point.text}
            </li>
          ))}
        </ul>
        <FilledButton className="min-h-[52px] w-full print:hidden" onClick={() => window.print()}>
          {copy.printNotice}
        </FilledButton>
      </main>

      <footer className="px-5 pb-4 print:hidden">
        <a href="/" className={LINK}>
          {copy.footerBrand}
        </a>
      </footer>
    </div>
  );
}
