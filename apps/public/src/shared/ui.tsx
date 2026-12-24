import type { Language } from '@clinic-os/schemas';
import { MessageLine, OfflineMessage } from '@clinic-os/ui';
import { useEffect, useState } from 'react';

/* Small pieces the patient pages share. Colours and type come from @clinic-os/ui. */

export const FOCUS =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-soma-pen';

export const LINK = `inline-flex min-h-[44px] items-center font-semibold text-soma-pen underline-offset-4 hover:text-soma-deep hover:underline md:min-h-[40px] ${FOCUS}`;

export const PAGE =
  'mx-auto flex min-h-screen w-full max-w-[480px] flex-col bg-white font-soma text-soma-lg text-soma-ink';

export const TITLE = 'font-soma-head text-soma-title';

export function useOffline(): boolean {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const update = () => setOffline(navigator.onLine === false);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return offline;
}

/** The shared offline line, in the one language the page is showing. */
export function Offline({ language = 'en' }: { language?: Language }) {
  const offline = useOffline();
  if (language === 'en') return <OfflineMessage offline={offline} />;
  return offline ? (
    <MessageLine tone="warn" lead="इंटरनेट नहीं है।">
      आप यह पेज पढ़ सकते हैं। इंटरनेट आने तक बदलाव सेव नहीं होंगे।
    </MessageLine>
  ) : null;
}

/** A word that is on or off. The chosen one is underlined and bold. */
export function Word({
  on,
  onClick,
  children,
  disabled,
}: {
  on: boolean;
  onClick: () => void;
  children: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`min-h-[44px] min-w-[44px] border-b-2 text-soma-lg disabled:opacity-60 md:min-h-[40px] ${FOCUS} ${
        on ? 'border-soma-pen font-bold text-soma-ink' : 'border-transparent text-soma-muted'
      }`}
    >
      {children}
    </button>
  );
}

export function LanguageWords({
  label,
  language,
  onChange,
}: {
  label: string;
  language: Language;
  onChange: (next: Language) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 gap-4 print:hidden">
      <Word on={language === 'en'} onClick={() => onChange('en')}>
        EN
      </Word>
      <Word on={language === 'hi'} onClick={() => onChange('hi')}>
        हिन्दी
      </Word>
    </div>
  );
}

/** The clinic's name across the top of a patient page. */
export function ClinicBand({ name, children }: { name: string; children?: React.ReactNode }) {
  return (
    <header className="sticky top-0 z-20 flex min-h-[56px] items-center justify-between gap-3 bg-soma-side px-5 print:static">
      <span className="truncate font-semibold">{name}</span>
      {children}
    </header>
  );
}
