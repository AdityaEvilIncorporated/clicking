import { Logo, MedicineListCredit, WordAction } from '@clinic-os/ui';
import { useEffect, useState } from 'react';
import {
  getJson,
  useSiteContent,
  type ContentLang,
  type PageText,
  type Published,
} from '../shared/content';
import { RichBlocks } from '../shared/RichBlocks';
import { FOCUS, LanguageWords, LINK, Offline } from '../shared/ui';
import type { LegalPageInfo } from './pages';

const WORDS = {
  en: {
    loading: 'Opening the page',
    missing: 'This page is not available yet.',
    failed: 'This page did not load. Check your internet.',
    retry: 'Try again',
    version: 'Version',
    home: 'Home',
    language: 'Language',
    locale: 'en-IN',
  },
  hi: {
    loading: 'पेज खुल रहा है',
    missing: 'यह पेज अभी उपलब्ध नहीं है।',
    failed: 'पेज नहीं खुला। अपना इंटरनेट जाँचें।',
    retry: 'फिर कोशिश करें',
    version: 'संस्करण',
    home: 'होम',
    language: 'भाषा',
    locale: 'hi-IN',
  },
} as const;

const dateOf = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale, {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(iso));

export interface LegalPageProps {
  page: LegalPageInfo;
  /** Preloaded answer, for tests and server rendering. */
  initialContent?: Published<PageText>;
  initialRelease?: string | null;
}

export function LegalPage({ page, initialContent, initialRelease = null }: LegalPageProps) {
  const [language, setLanguage] = useState<ContentLang>('en');
  const [content, setContent] = useState<Published<PageText> | null>(initialContent ?? null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Asked in Hindi: the list says whether a Hindi version of this page is published.
  const hindiSite = useSiteContent('hi');
  const hasHindi =
    hindiSite?.pages.some((p) => p.key === page.key && p.version !== null && p.lang === 'hi') ??
    false;

  useEffect(() => {
    let stale = false;
    setFailed(false);
    getJson<Published<PageText>>(`/api/public/content/${page.key}?lang=${language}`)
      .then((found) => {
        if (!stale) setContent(found);
      })
      .catch(() => {
        if (!stale) setFailed(true);
      });
    return () => {
      stale = true;
    };
  }, [page.key, language, attempt]);

  // The licence of the medicine list asks for a credit line while that list is in use. It stands on
  // one page, whether or not our own terms are published yet.
  const [release, setRelease] = useState<string | null>(initialRelease);
  const hasCredit = page.name === 'terms';
  useEffect(() => {
    if (!hasCredit) return;
    let stale = false;
    getJson<{ release: string | null }>('/api/public/medicine-list')
      .then((found) => {
        if (!stale) setRelease(found.release);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [hasCredit]);

  const shown = content?.version ? content : null;
  const words = WORDS[shown?.lang ?? language];

  useEffect(() => {
    document.title = `${shown?.value?.title ?? page.label} · Soma`;
  }, [shown, page.label]);

  return (
    <div
      lang={shown?.lang ?? 'en'}
      className="flex min-h-screen flex-col bg-white font-soma text-soma-lg text-soma-ink"
    >
      <Offline language={shown?.lang ?? 'en'} />
      <header className="bg-soma-wash">
        <div className="mx-auto flex min-h-[72px] w-full max-w-[760px] items-center justify-between gap-4 px-6">
          <a href="/" aria-label="Soma home" className={FOCUS}>
            <Logo size={32} />
          </a>
          {hasHindi && (
            <LanguageWords label={words.language} language={language} onChange={setLanguage} />
          )}
        </div>
      </header>
      <main className="mx-auto w-full max-w-[760px] flex-1 px-6 py-8">
        {shown?.value ? (
          <article>
            <h1 className="font-soma-head text-soma-title">{shown.value.title}</h1>
            <p className="pb-6 text-soma-sm text-soma-muted">
              {words.version} {shown.version}
              {shown.published_at ? `, ${dateOf(shown.published_at, words.locale)}` : ''}
            </p>
            <RichBlocks blocks={shown.value.body} />
          </article>
        ) : (
          <>
            <h1 className="pb-3 font-soma-head text-soma-title">{page.label}</h1>
            {failed ? (
              <p role="alert">
                {words.failed}{' '}
                <WordAction onClick={() => setAttempt((n) => n + 1)}>{words.retry}</WordAction>
              </p>
            ) : (
              <p role="status">{content ? words.missing : words.loading}</p>
            )}
          </>
        )}
        {hasCredit && release && (
          <section aria-label="Medicine list" className="pt-8">
            <MedicineListCredit release={release} />
          </section>
        )}
      </main>
      <footer className="mx-auto w-full max-w-[760px] px-6 py-6">
        <a href="/" className={LINK}>
          {words.home}
        </a>
      </footer>
    </div>
  );
}
