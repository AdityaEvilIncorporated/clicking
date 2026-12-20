import { useEffect, useState } from 'react';
import { AppBootLoader } from '@clinic-os/ui';
import { AdminSidebar, type AdminNavSection } from './components/AdminSidebar';
import {
  ApiClientError,
  getAdminWhoAmI,
  signOutAdmin,
  type AdminClinicDetail,
  type AdminClinicListItem,
  type AdminDockRequestItem,
  type AdminOverviewResponse,
} from './lib/admin-api';
import { AdminLoginPage, type LoginPhase } from './pages/AdminLoginPage';
import { AdminOverviewPage } from './pages/AdminOverviewPage';
import { ClinicDetailPage } from './pages/ClinicDetailPage';
import { ClinicsDirectoryPage } from './pages/ClinicsDirectoryPage';
import { RequestsInboxPage } from './pages/RequestsInboxPage';

export interface AppProps {
  initialPath?: string;
  /** Skip session probe (tests/SSR). */
  initialAuthState?: 'loading' | 'authenticated' | 'unauthenticated';
  initialLoginPhase?: LoginPhase;
  initialOverview?: AdminOverviewResponse;
  initialClinics?: AdminClinicListItem[];
  initialClinicDetail?: AdminClinicDetail;
  initialRequests?: AdminDockRequestItem[];
}

export function App({
  initialPath,
  initialAuthState,
  initialLoginPhase = 'email',
  initialOverview,
  initialClinics,
  initialClinicDetail,
  initialRequests,
}: AppProps = {}) {
  const [pathname, setPathname] = useState<string>(
    initialPath ?? (typeof window !== 'undefined' ? window.location.pathname : '/'),
  );
  const [authState, setAuthState] = useState<'loading' | 'authenticated' | 'unauthenticated'>(
    initialAuthState ?? (typeof window === 'undefined' ? 'unauthenticated' : 'loading'),
  );
  const [loginPhase, setLoginPhase] = useState<LoginPhase>(initialLoginPhase);
  const [onboardOpen, setOnboardOpen] = useState(false);

  useEffect(() => {
    if (initialPath || typeof window === 'undefined') return;
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [initialPath]);

  useEffect(() => {
    if (initialAuthState || typeof window === 'undefined') return;
    let cancelled = false;
    void getAdminWhoAmI()
      .then(() => {
        if (!cancelled) setAuthState('authenticated');
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.code === 'TWO_FACTOR_REQUIRED') {
          setLoginPhase('enroll');
        } else if (err instanceof ApiClientError && err.code === 'FORBIDDEN') {
          setLoginPhase('forbidden');
        } else {
          setLoginPhase('email');
        }
        setAuthState('unauthenticated');
      });
    return () => {
      cancelled = true;
    };
  }, [initialAuthState]);

  const navigate = (nextPath: string) => {
    if (typeof window !== 'undefined' && !initialPath) {
      window.history.pushState({}, '', nextPath);
    }
    setPathname(nextPath);
  };

  if (authState === 'loading') {
    return (
      <div className="min-h-screen bg-dark-background flex items-center justify-center p-gutter-xl">
        <AppBootLoader label="Verifying Super Admin session" />
      </div>
    );
  }

  if (authState === 'unauthenticated' || pathname === '/login') {
    return (
      <AdminLoginPage
        initialPhase={loginPhase}
        onAuthenticated={() => {
          setAuthState('authenticated');
          if (pathname === '/login') navigate('/');
        }}
      />
    );
  }

  const clinicMatch = pathname.match(/^\/clinics\/([^/]+)$/);
  const activeNav: AdminNavSection = pathname.startsWith('/clinics')
    ? 'clinics'
    : pathname.startsWith('/requests')
      ? 'requests'
      : pathname.startsWith('/catalog')
        ? 'catalog'
        : pathname.startsWith('/system')
          ? 'system'
          : 'overview';

  return (
    <div className="min-h-screen bg-light-background text-light-on-background flex">
      <AdminSidebar
        active={activeNav}
        pendingRequests={initialOverview?.kpis.pending_requests ?? 0}
        onNavigate={(p) => {
          setOnboardOpen(false);
          navigate(p);
        }}
        onSignOut={() => {
          void signOutAdmin().then(() => {
            setLoginPhase('email');
            setAuthState('unauthenticated');
            navigate('/login');
          });
        }}
      />

      <main className="flex-1 flex flex-col min-w-0">
        {clinicMatch?.[1] ? (
          <ClinicDetailPage
            clinicId={clinicMatch[1]}
            {...(initialClinicDetail ? { initialDetail: initialClinicDetail } : {})}
            onNavigate={navigate}
          />
        ) : activeNav === 'clinics' ? (
          <ClinicsDirectoryPage
            {...(initialClinics ? { initialClinics } : {})}
            {...(initialOverview?.plans ? { plans: initialOverview.plans } : {})}
            initialOnboardOpen={onboardOpen}
            onNavigate={navigate}
          />
        ) : activeNav === 'requests' ? (
          <RequestsInboxPage
            {...(initialRequests ? { initialRequests } : {})}
          />
        ) : activeNav === 'catalog' ? (
          <div className="flex-1 p-gutter-xl max-w-4xl mx-auto w-full flex flex-col gap-gutter-md">
            <h1 className="font-headline text-headline-lg text-light-on-surface">
              Plans &amp; Dock Catalog
            </h1>
            <p className="font-body text-body-md text-light-on-surface-variant">
              Manage per-clinic plans and dock overrides inside Clinics → Manage → Dock Switchboard.
            </p>
            <div>
              <button
                type="button"
                onClick={() => navigate('/clinics')}
                className="min-h-[40px] px-gutter-md rounded-lg bg-clinical-teal text-light-on-primary font-label text-label-sm"
              >
                Open Clinics Switchboard
              </button>
            </div>
          </div>
        ) : activeNav === 'system' ? (
          <div className="flex-1 p-gutter-xl max-w-4xl mx-auto w-full flex flex-col gap-gutter-md">
            <h1 className="font-headline text-headline-lg text-light-on-surface">
              System &amp; AI Ops
            </h1>
            <p className="font-body text-body-md text-light-on-surface-variant">
              Ambient Scribe requires 0% hallucinated doses and ≥ 92% drug F1 on owner clips in
              India (`vertex` / `azure_bedrock`, `vertex_mumbai`) before toggling live per clinic.
            </p>
          </div>
        ) : (
          <AdminOverviewPage
            {...(initialOverview ? { initialData: initialOverview } : {})}
            onNavigate={navigate}
            onOpenOnboard={() => {
              setOnboardOpen(true);
              navigate('/clinics');
            }}
          />
        )}
      </main>
    </div>
  );
}
