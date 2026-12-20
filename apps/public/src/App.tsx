import { PatientRxPage } from './rx-card/PatientRxPage';
import type { PatientRxCardData, PublicRxMeta } from './rx-card/format';

export interface AppProps {
  /** Path override for SSR / unit testing (defaults to window.location.pathname). */
  initialPath?: string;
  /** Optional preloaded C2 metadata (for SSR / unit testing). */
  initialRxMeta?: PublicRxMeta;
  /** Optional preloaded unlocked C2 Rx card (for SSR / unit testing). */
  initialRxCard?: PatientRxCardData;
}

const RX_ROUTE_RE = /^\/p\/rx\/([^/]+)\/?$/;

export function App({ initialPath, initialRxMeta, initialRxCard }: AppProps = {}) {
  const pathname =
    initialPath ?? (typeof window !== 'undefined' ? window.location.pathname : '/');
  const rxMatch = RX_ROUTE_RE.exec(pathname);

  if (rxMatch?.[1]) {
    const token = decodeURIComponent(rxMatch[1]);
    return (
      <PatientRxPage
        token={token}
        {...(initialRxMeta ? { initialMeta: initialRxMeta } : {})}
        {...(initialRxCard ? { initialCard: initialRxCard } : {})}
      />
    );
  }

  return (
    <main className="min-h-screen bg-light-background text-light-on-background font-body p-gutter-xl max-w-2xl mx-auto">
      <h1 className="font-headline text-headline-lg text-light-on-surface">Hello from public</h1>
      <p className="mt-gutter-sm text-body-md text-light-on-surface-variant">Public site</p>
    </main>
  );
}
