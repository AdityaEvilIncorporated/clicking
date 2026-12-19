import { useEffect, useState } from 'react';
import { AuthOnboardingPage } from './pages/AuthOnboardingPage';
import { ReceptionPage } from './pages/ReceptionPage';
import { UiKitPage } from './pages/UiKitPage';

export interface AppProps {
  initialPath?: string;
}

export function App({ initialPath }: AppProps = {}) {
  const [pathname, setPathname] = useState<string>(
    initialPath ?? (typeof window !== 'undefined' ? window.location.pathname : '/'),
  );

  useEffect(() => {
    if (initialPath || typeof window === 'undefined') return;
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [initialPath]);

  const navigate = (nextPath: string) => {
    if (typeof window !== 'undefined' && !initialPath) {
      window.history.pushState({}, '', nextPath);
    }
    setPathname(nextPath);
  };

  if (pathname === '/ui-kit' || pathname.startsWith('/ui-kit/')) {
    return <UiKitPage />;
  }

  if (pathname === '/login' || pathname.startsWith('/login/')) {
    return <AuthOnboardingPage initialStep={0} onNavigate={navigate} />;
  }

  if (pathname === '/onboarding' || pathname.startsWith('/onboarding/')) {
    return <AuthOnboardingPage initialStep={1} onNavigate={navigate} />;
  }

  if (pathname === '/reception' || pathname.startsWith('/reception/')) {
    return <ReceptionPage onNavigate={navigate} />;
  }

  return (
    <main className="min-h-screen bg-light-background text-light-on-background p-gutter-xl flex flex-col gap-gutter-md">
      <h1 className="font-headline text-headline-lg text-light-on-surface">Hello from web</h1>
      <p className="font-body text-body-md text-light-on-surface-variant">
        Doctor and reception app
      </p>
      <div className="flex flex-wrap items-center gap-gutter-sm">
        <a
          href="/login"
          onClick={(e) => {
            e.preventDefault();
            navigate('/login');
          }}
          className="inline-flex items-center min-h-[40px] px-gutter-md rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm transition-colors duration-state-change"
        >
          Sign in (/login)
        </a>
        <a
          href="/onboarding"
          onClick={(e) => {
            e.preventDefault();
            navigate('/onboarding');
          }}
          className="inline-flex items-center min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface text-light-on-surface hover:bg-light-surface-container font-label text-label-sm transition-colors duration-state-change"
        >
          3-Min Setup (/onboarding)
        </a>
        <a
          href="/ui-kit"
          onClick={(e) => {
            e.preventDefault();
            navigate('/ui-kit');
          }}
          className="inline-flex items-center min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface text-light-on-surface hover:bg-light-surface-container font-label text-label-sm transition-colors duration-state-change"
        >
          Open UI Kit (/ui-kit)
        </a>
      </div>
    </main>
  );
}
