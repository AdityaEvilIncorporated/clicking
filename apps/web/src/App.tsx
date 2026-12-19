import { UiKitPage } from './pages/UiKitPage';

export interface AppProps {
  initialPath?: string;
}

export function App({ initialPath }: AppProps = {}) {
  const pathname =
    initialPath ?? (typeof window !== 'undefined' ? window.location.pathname : '/');

  if (pathname === '/ui-kit' || pathname.startsWith('/ui-kit/')) {
    return <UiKitPage />;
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
