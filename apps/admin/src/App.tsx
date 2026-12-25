import { useEffect, useState } from 'react';
import { OpeningSoma, PageGuard } from '@clinic-os/ui';
import { AdminSidebar } from './components/AdminSidebar';
import { SomaPage } from './components/SomaPage';
import { ApiClientError, loadAdminLevel, signOutAdmin, type AdminLevel } from './lib/admin-api';
import { AdminLevelProvider } from './lib/admin-level';
import { AdminLoginPage, type LoginPhase } from './pages/AdminLoginPage';
import { sectionForPath } from './sections';
import type { AdminInitialData } from './sections/types';

export interface AppProps extends AdminInitialData {
  initialPath?: string;
  /** Skip session probe (tests/SSR). */
  initialAuthState?: 'loading' | 'authenticated' | 'unauthenticated';
  initialLoginPhase?: LoginPhase;
  initialLevel?: AdminLevel;
}

export function App({
  initialPath,
  initialAuthState,
  initialLoginPhase = 'email',
  initialLevel = 'super_admin',
  ...initial
}: AppProps = {}) {
  const [pathname, setPathname] = useState<string>(
    initialPath ?? (typeof window !== 'undefined' ? window.location.pathname : '/'),
  );
  const [authState, setAuthState] = useState<'loading' | 'authenticated' | 'unauthenticated'>(
    initialAuthState ?? (typeof window === 'undefined' ? 'unauthenticated' : 'loading'),
  );
  const [loginPhase, setLoginPhase] = useState<LoginPhase>(initialLoginPhase);
  const [level, setLevel] = useState<AdminLevel>(initialLevel);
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
    void loadAdminLevel()
      .then((found) => {
        if (cancelled) return;
        setLevel(found);
        setAuthState('authenticated');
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
      <div className="flex min-h-screen items-center justify-center bg-white">
        <OpeningSoma />
      </div>
    );
  }

  if (authState === 'unauthenticated' || pathname === '/login') {
    return (
      <AdminLoginPage
        initialPhase={loginPhase}
        onAuthenticated={(found) => {
          setLevel(found);
          setAuthState('authenticated');
          if (pathname === '/login') navigate('/');
        }}
      />
    );
  }

  const section = sectionForPath(pathname, level);

  return (
    <AdminLevelProvider value={level}>
      <div className="flex min-h-screen flex-col bg-white font-soma text-soma-md text-soma-ink md:flex-row">
        <AdminSidebar
          active={section?.key}
          initial={initial}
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

        <main className="flex min-w-0 flex-1 flex-col">
          {section ? (
            <PageGuard page={pathname}>
              {section.render({ pathname, initial, navigate, onboardOpen, setOnboardOpen })}
            </PageGuard>
          ) : (
            <SomaPage
              title="Nothing to edit yet"
              intro="Texts and branding will open here for editors."
            >
              {null}
            </SomaPage>
          )}
        </main>
      </div>
    </AdminLevelProvider>
  );
}
