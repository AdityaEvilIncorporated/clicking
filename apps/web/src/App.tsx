import { useEffect, useState } from 'react';
import { DockProvider, findDockRoute } from '@clinic-os/dock-sdk/react';
import { StationShell } from '@clinic-os/station/web';
import { webDocks } from './docks.gen';
import { devEnabledDocks } from './dev-docks';
import { AuthOnboardingPage } from './pages/AuthOnboardingPage';
import { ConsultPage } from './pages/ConsultPage';
import { DevRecorderPage } from './pages/DevRecorderPage';
import { DocksPlanPage } from './pages/DocksPlanPage';
import { OwnerOverviewPage } from './pages/OwnerOverviewPage';
import { PatientsPage } from './pages/PatientsPage';
import { ReceptionPage } from './pages/ReceptionPage';
import { SettingsPage } from './pages/SettingsPage';
import { UiKitPage } from './pages/UiKitPage';

export interface AppProps {
  initialPath?: string;
  /** Enabled dock ids. Until T-009 serves GET /api/docks, none (fail closed) outside dev. */
  enabledDocks?: readonly string[];
  /** Override dev-only route visibility in unit tests; defaults to `import.meta.env.DEV`. */
  devMode?: boolean;
}

export function App({ initialPath, enabledDocks, devMode }: AppProps = {}) {
  const [pathname, setPathname] = useState<string>(
    initialPath ?? (typeof window !== 'undefined' ? window.location.pathname : '/'),
  );
  const [liveDocks, setLiveDocks] = useState<readonly string[] | null>(null);

  useEffect(() => {
    if (initialPath || typeof window === 'undefined') return;
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [initialPath]);

  // Sync enabled docks from GET /api/docks and listen to /api/realtime/stream so Super Admin
  // DockToggleSwitch updates reflect in the clinic sidebar within < 1 s via SSE (T-010, T-016).
  useEffect(() => {
    if (enabledDocks !== undefined || typeof window === 'undefined') return;
    if (devEnabledDocks().length > 0) return;
    let closed = false;
    let es: EventSource | null = null;

    const refreshDocks = async (): Promise<boolean> => {
      try {
        const res = await fetch('/api/docks', { credentials: 'same-origin' });
        if (!res.ok || closed) return false;
        const body = (await res.json()) as { enabled?: unknown };
        if (Array.isArray(body.enabled) && !closed) {
          setLiveDocks(body.enabled.filter((x): x is string => typeof x === 'string'));
        }
        return true;
      } catch {
        return false;
      }
    };

    void refreshDocks().then((authenticated) => {
      if (!authenticated || closed || typeof EventSource === 'undefined') return;
      es = new EventSource('/api/realtime/stream');
      const handleDockUpdate = (ev: MessageEvent) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as {
            payload?: { enabled_docks?: unknown };
          };
          const next = parsed.payload?.enabled_docks;
          if (Array.isArray(next)) {
            setLiveDocks(next.filter((x): x is string => typeof x === 'string'));
            return;
          }
        } catch {
          // Fall back to /api/docks fetch below.
        }
        void refreshDocks();
      };
      es.addEventListener('docks.updated', handleDockUpdate as EventListener);
      es.addEventListener('realtime.resync', () => void refreshDocks());
    });

    return () => {
      closed = true;
      es?.close();
    };
  }, [enabledDocks]);

  const navigate = (nextPath: string) => {
    if (typeof window !== 'undefined' && !initialPath) window.history.pushState({}, '', nextPath);
    setPathname(nextPath);
  };
  const is = (p: string) => pathname === p || pathname.startsWith(`${p}/`);

  if (is('/ui-kit')) return <UiKitPage />;
  if (is('/dev/recorder') && (devMode ?? import.meta.env.DEV)) {
    return <DevRecorderPage onNavigate={navigate} />;
  }
  // a1 (T-009, AGY's screens): sign-in, 3-minute setup, then the reception home.
  if (is('/login')) return <AuthOnboardingPage initialStep={0} onNavigate={navigate} />;
  if (is('/onboarding')) return <AuthOnboardingPage initialStep={1} onNavigate={navigate} />;
  if (is('/reception')) return <ReceptionPage onNavigate={navigate} />;
  if (is('/consult')) {
    const seg = pathname.startsWith('/consult/')
      ? pathname.slice('/consult/'.length).split('/')[0] || null
      : null;
    const queryEnc =
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('encounter')
        : null;
    const consultDocks = enabledDocks ?? (devEnabledDocks().length > 0 ? devEnabledDocks() : liveDocks ?? undefined);
    return (
      <ConsultPage
        encounterId={seg ?? queryEnc}
        onNavigate={navigate}
        {...(consultDocks ? { enabledDocks: consultDocks } : {})}
      />
    );
  }
  if (is('/patients')) {
    const patientId = pathname.startsWith('/patients/')
      ? pathname.slice('/patients/'.length).split('/')[0] || null
      : null;
    return (
      <PatientsPage
        selectedPatientId={patientId}
        onNavigate={navigate}
        {...(enabledDocks ? { enabledDocks } : {})}
      />
    );
  }
  if (is('/settings')) return <SettingsPage onNavigate={navigate} />;
  if (is('/overview')) return <OwnerOverviewPage onNavigate={navigate} />;
  if (is('/docks')) return <DocksPlanPage onNavigate={navigate} />;

  const devDocks = devEnabledDocks();
  const resolvedDocks = enabledDocks ?? (devDocks.length > 0 ? devDocks : (liveDocks ?? []));

  const dockPath = is('/billing')
    ? '/fee-tally'
    : is('/templates')
      ? '/templates-formulary'
      : pathname;
  if (findDockRoute(webDocks, dockPath)) {
    return (
      <DockProvider docks={webDocks} enabled={resolvedDocks}>
        <div className="min-h-screen bg-light-background text-light-on-background p-gutter-xl">
          <StationShell path={dockPath} />
        </div>
      </DockProvider>
    );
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
          href="/ui-kit"
          className="inline-flex items-center min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface text-light-on-surface hover:bg-light-surface-container font-label text-label-sm transition-colors duration-state-change"
        >
          Open UI Kit (/ui-kit)
        </a>
      </div>
    </main>
  );
}
