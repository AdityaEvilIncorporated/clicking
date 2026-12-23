import { useEffect, useState } from 'react';
import { AppBootLoader } from '@clinic-os/ui';
import { AdminSidebar } from './components/AdminSidebar';
import { ApiClientError, getAdminWhoAmI, signOutAdmin } from './lib/admin-api';
import { AdminLoginPage, type LoginPhase } from './pages/AdminLoginPage';
import { sectionForPath } from './sections';
import type { AdminInitialData } from './sections/types';

export interface AppProps extends AdminInitialData {
  initialPath?: string;
  /** Skip session probe (tests/SSR). */
  initialAuthState?: 'loading' | 'authenticated' | 'unauthenticated';
  initialLoginPhase?: LoginPhase;
}

export function App({
  initialPath,
  initialAuthState,
  initialLoginPhase = 'email',
  ...initial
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

  const section = sectionForPath(pathname);

  return (
    <div className="min-h-screen bg-light-background text-light-on-background flex">
      <AdminSidebar
        active={section.key}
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

      <main className="flex-1 flex flex-col min-w-0">
        {section.render({ pathname, initial, navigate, onboardOpen, setOnboardOpen })}
      </main>
    </div>
  );
}
