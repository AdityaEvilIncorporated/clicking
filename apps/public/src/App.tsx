import type { Language } from '@clinic-os/schemas';
import { OnlineBookingPage } from './booking/OnlineBookingPage';
import type { PublicBookingConfirmation, PublicBookingMeta } from './booking/format';
import { QrCheckInPage } from './checkin/QrCheckInPage';
import type { CheckInClinicMeta, IssuedTokenResult } from './checkin/format';
import { LandingPage } from './landing/LandingPage';
import { LegalPage } from './legal/LegalPage';
import { findLegalPage } from './legal/pages';
import { PrivacyCardPage } from './privacy/PrivacyCardPage';
import { PatientRxPage } from './rx-card/PatientRxPage';
import type { PatientRxCardData, PublicRxMeta } from './rx-card/format';
import { TvBoardPage, type TvBoardData } from './tv/TvBoardPage';

export interface AppProps {
  /** Path override for SSR / unit testing (defaults to window.location.pathname). */
  initialPath?: string;
  /** Optional preloaded C2 metadata (for SSR / unit testing). */
  initialRxMeta?: PublicRxMeta;
  /** Optional preloaded unlocked C2 Rx card (for SSR / unit testing). */
  initialRxCard?: PatientRxCardData;
  /** Optional initial language override for C5 privacy card (for SSR / unit testing). */
  initialPrivacyLanguage?: Language;
  /** Optional preloaded C4 clinic metadata (for SSR / unit testing). */
  initialCheckinMeta?: CheckInClinicMeta;
  /** Optional initial language override for C4 check-in (for SSR / unit testing). */
  initialCheckinLanguage?: Language;
  /** Optional preloaded C4 token result (for SSR / unit testing). */
  initialCheckinToken?: IssuedTokenResult;
  /** Optional preloaded C3 TV board snapshot (for SSR / unit testing). */
  initialTvBoard?: TvBoardData;
  /** Optional preloaded C5 online booking metadata (for SSR / unit testing). */
  initialBookingMeta?: PublicBookingMeta;
  /** Optional preloaded C5 booking confirmation card (for SSR / unit testing). */
  initialBookingConfirmation?: PublicBookingConfirmation;
}

const RX_ROUTE_RE = /^\/p\/rx\/([^/]+)\/?$/;
const PRIVACY_ROUTE_RE = /^\/p\/privacy\/([^/]+)\/?$/;
const CHECKIN_ROUTE_RE = /^\/p\/checkin\/([^/]+)\/?$/;
const BOOK_ROUTE_RE = /^\/p\/book\/([^/]+)\/?$/;
const EMBED_BOOK_ROUTE_RE = /^\/p\/embed\/book\/([^/]+)\/?$/;
const TV_ROUTE_RE = /^\/p\/tv\/([^/]+)\/?$/;
const LEGAL_ROUTE_RE = /^\/legal\/([^/]+)\/?$/;

export function App({
  initialPath,
  initialRxMeta,
  initialRxCard,
  initialPrivacyLanguage,
  initialCheckinMeta,
  initialCheckinLanguage,
  initialCheckinToken,
  initialTvBoard,
  initialBookingMeta,
  initialBookingConfirmation,
}: AppProps = {}) {
  const pathname = initialPath ?? (typeof window !== 'undefined' ? window.location.pathname : '/');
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

  const privacyMatch = PRIVACY_ROUTE_RE.exec(pathname);
  if (privacyMatch?.[1]) {
    const slug = decodeURIComponent(privacyMatch[1]);
    return (
      <PrivacyCardPage
        slug={slug}
        {...(initialPrivacyLanguage ? { initialLanguage: initialPrivacyLanguage } : {})}
      />
    );
  }

  const checkinMatch = CHECKIN_ROUTE_RE.exec(pathname);
  if (checkinMatch?.[1]) {
    const slug = decodeURIComponent(checkinMatch[1]);
    return (
      <QrCheckInPage
        slug={slug}
        {...(initialCheckinMeta ? { initialMeta: initialCheckinMeta } : {})}
        {...(initialCheckinLanguage ? { initialLanguage: initialCheckinLanguage } : {})}
        {...(initialCheckinToken ? { initialToken: initialCheckinToken } : {})}
      />
    );
  }

  const embedBookMatch = EMBED_BOOK_ROUTE_RE.exec(pathname);
  if (embedBookMatch?.[1]) {
    const slug = decodeURIComponent(embedBookMatch[1]);
    return (
      <OnlineBookingPage
        slug={slug}
        embedded
        {...(initialBookingMeta ? { initialMeta: initialBookingMeta } : {})}
        {...(initialBookingConfirmation ? { initialConfirmation: initialBookingConfirmation } : {})}
      />
    );
  }

  const bookMatch = BOOK_ROUTE_RE.exec(pathname);
  if (bookMatch?.[1]) {
    const slug = decodeURIComponent(bookMatch[1]);
    return (
      <OnlineBookingPage
        slug={slug}
        {...(initialBookingMeta ? { initialMeta: initialBookingMeta } : {})}
        {...(initialBookingConfirmation ? { initialConfirmation: initialBookingConfirmation } : {})}
      />
    );
  }

  const tvMatch = TV_ROUTE_RE.exec(pathname);
  if (tvMatch?.[1]) {
    const deviceCode = decodeURIComponent(tvMatch[1]);
    return (
      <TvBoardPage
        deviceCode={deviceCode}
        {...(initialTvBoard ? { initialBoard: initialTvBoard } : {})}
      />
    );
  }

  const legalPage = findLegalPage(LEGAL_ROUTE_RE.exec(pathname)?.[1] ?? '');
  if (legalPage) return <LegalPage page={legalPage} />;

  return <LandingPage />;
}
