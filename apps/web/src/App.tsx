import { DockProvider, findDockRoute } from '@clinic-os/dock-sdk/react';
import { StationShell } from '@clinic-os/station/web';
import { webDocks } from './docks.gen';
import { devEnabledDocks } from './dev-docks';
import { UiKitPage } from './pages/UiKitPage';

export interface AppProps {
  initialPath?: string;
  /** Enabled dock ids. Until T-009 serves GET /api/docks, none (fail closed) outside dev. */
  enabledDocks?: readonly string[];
}

export function App({ initialPath, enabledDocks }: AppProps = {}) {
  const pathname =
    initialPath ?? (typeof window !== 'undefined' ? window.location.pathname : '/');

  if (pathname === '/ui-kit' || pathname.startsWith('/ui-kit/')) {
    return <UiKitPage />;
  }

  if (findDockRoute(webDocks, pathname)) {
    return (
      <DockProvider docks={webDocks} enabled={enabledDocks ?? devEnabledDocks()}>
        <div className="min-h-screen bg-light-background text-light-on-background p-gutter-xl">
          <StationShell path={pathname} />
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
      <div>
        <a
          href="/ui-kit"
          className="inline-flex items-center min-h-[40px] px-gutter-md rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm transition-colors duration-state-change"
        >
          Open UI Kit (/ui-kit)
        </a>
      </div>
    </main>
  );
}
