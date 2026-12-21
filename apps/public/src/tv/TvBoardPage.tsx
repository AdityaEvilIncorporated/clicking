import { loadDevanagariFont } from '@clinic-os/ui';
import { useEffect, useState } from 'react';

export interface TvBoardToken {
  token: string;
  tokenNumber: number;
  displayName: string | null;
}

export interface TvBoardData {
  deviceCode: string;
  clinic: {
    name: string;
    slug: string | null;
    cabinLabel: string;
    doctorDisplay: string | null;
  };
  settings: {
    showPatientName: boolean;
    showQrFooter: boolean;
    qrCheckinPath: string | null;
    tokenPrefix: string;
  };
  nowServing: (TvBoardToken & { cabinLabel: string }) | null;
  nextTokens: TvBoardToken[];
  updatedAt?: string;
}

export interface TvBoardPageProps {
  deviceCode: string;
  /** Optional preloaded snapshot for SSR / unit testing. */
  initialBoard?: TvBoardData;
}

function formatIstClock(date: Date): string {
  try {
    const timePart = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
    const datePart = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    }).format(date);
    return `${timePart.toUpperCase()} · ${datePart}`;
  } catch {
    return 'IST Live';
  }
}

export function TvBoardPage({ deviceCode, initialBoard }: TvBoardPageProps) {
  const [board, setBoard] = useState<TvBoardData | null>(initialBoard ?? null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'disabled' | 'not_found'>(
    initialBoard ? 'ready' : 'loading',
  );
  const [clockLabel, setClockLabel] = useState(() => formatIstClock(new Date()));

  useEffect(() => {
    void loadDevanagariFont();
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      setClockLabel(formatIstClock(new Date()));
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (initialBoard) return;
    let active = true;
    let source: EventSource | null = null;

    const loadSnapshot = async () => {
      try {
        const res = await fetch(`/api/public/tv/${encodeURIComponent(deviceCode)}`);
        if (!active) return;
        if (res.status === 403) {
          setStatus('disabled');
          return;
        }
        if (res.status === 404) {
          setStatus('not_found');
          return;
        }
        if (!res.ok) return;
        const body = (await res.json()) as TvBoardData;
        if (!active) return;
        setBoard(body);
        setStatus('ready');
      } catch {
        // Keep last visible snapshot if momentarily offline
      }
    };

    void loadSnapshot();

    if (typeof EventSource !== 'undefined') {
      source = new EventSource(`/api/public/tv/${encodeURIComponent(deviceCode)}/stream`);
      const onSnapshot = (evt: MessageEvent<string>) => {
        if (!active) return;
        try {
          const next = JSON.parse(evt.data) as TvBoardData;
          if (next && typeof next === 'object' && 'clinic' in next) {
            setBoard(next);
            setStatus('ready');
          }
        } catch {
          // Ignore malformed event payload
        }
      };
      const onTriggerRefresh = () => {
        if (active) void loadSnapshot();
      };
      source.addEventListener('board.snapshot', onSnapshot as EventListener);
      source.addEventListener('queue.updated', onTriggerRefresh);
      source.addEventListener('encounter.created', onTriggerRefresh);
      source.addEventListener('rx.approved', onTriggerRefresh);
    }

    // Gentle polling fallback if EventSource is blocked or idle
    const pollTimer = window.setInterval(() => {
      if (active) void loadSnapshot();
    }, 15_000);

    return () => {
      active = false;
      source?.close();
      window.clearInterval(pollTimer);
    };
  }, [deviceCode, initialBoard]);

  if (status === 'not_found') {
    return (
      <main className="min-h-screen bg-light-background text-light-on-background flex items-center justify-center p-gutter-xl">
        <div className="max-w-md w-full bg-light-surface border border-light-outline-variant rounded-xl p-section text-center flex flex-col gap-gutter-sm">
          <h1 className="font-headline text-headline-md text-light-on-surface">
            TV Screen Not Paired
          </h1>
          <p className="font-body text-body-md text-light-on-surface-variant">
            This waiting-room TV link is invalid or has been revoked by the clinic.
          </p>
        </div>
      </main>
    );
  }

  if (status === 'disabled') {
    return (
      <main className="min-h-screen bg-light-background text-light-on-background flex items-center justify-center p-gutter-xl">
        <div className="max-w-md w-full bg-light-surface border border-light-outline-variant rounded-xl p-section text-center flex flex-col gap-gutter-sm">
          <h1 className="font-headline text-headline-md text-light-on-surface">
            Waiting Room TV Inactive
          </h1>
          <p className="font-body text-body-md text-light-on-surface-variant">
            Waiting Room TV display is currently turned off for this clinic.
          </p>
        </div>
      </main>
    );
  }

  const clinicName = board?.clinic.name ?? 'Clinic Waiting Room';
  const clinicInitial = clinicName.trim().charAt(0).toUpperCase() || 'C';
  const cabinLabel = board?.clinic.cabinLabel ?? 'Cabin 1';
  const doctorDisplay = board?.clinic.doctorDisplay ?? null;
  const headerSubtitle = doctorDisplay ? `${doctorDisplay} · ${cabinLabel}` : cabinLabel;
  const showName = board?.settings.showPatientName === true;
  const showQrFooter = board?.settings.showQrFooter ?? true;
  const qrPath =
    board?.settings.qrCheckinPath ??
    (board?.clinic.slug ? `/p/checkin/${board.clinic.slug}` : 'Ask Reception');
  const nowServing = board?.nowServing ?? null;
  const nextTokens = (board?.nextTokens ?? []).slice(0, 5);

  return (
    <div
      data-tv-board={deviceCode}
      className="bg-light-background text-light-on-background font-body min-h-screen flex flex-col p-gutter-xl justify-between"
    >
      {/* Clean Clinic Header */}
      <header className="flex items-center justify-between border-b border-light-outline-variant pb-gutter-lg gap-gutter-md">
        <div className="flex items-center gap-gutter-md">
          <div className="w-10 h-10 rounded bg-light-primary text-light-on-primary flex items-center justify-center font-headline text-title-md">
            {clinicInitial}
          </div>
          <div>
            <h1 className="font-headline text-headline-md text-light-on-surface">{clinicName}</h1>
            <p className="font-body text-body-sm text-light-on-surface-variant">{headerSubtitle}</p>
          </div>
        </div>
        <span className="font-mono text-title-md text-light-on-surface-variant tabular-nums">
          {clockLabel}
        </span>
      </header>

      {/* Giant NOW SERVING + Next 5 Tokens */}
      <main className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-center py-gutter-xl">
        <section
          aria-label="Now Serving"
          className="lg:col-span-7 bg-light-surface border-2 border-light-primary rounded-xl p-section flex flex-col items-center justify-center text-center gap-gutter-md h-full"
        >
          <div className="flex flex-col gap-gutter-xs">
            <span className="font-label text-title-md text-light-primary uppercase tracking-wider">
              Now Serving
            </span>
            <span className="font-devanagari text-devanagari-md text-light-on-surface-variant">
              अब आपकी बारी है
            </span>
          </div>
          <div
            data-testid="now-serving-token"
            className="font-mono font-bold text-light-primary tabular-nums leading-none"
            style={{ fontSize: '96px' }}
          >
            {nowServing ? nowServing.token : '—'}
          </div>
          <p className="font-headline text-headline-md text-light-on-surface">
            {nowServing
              ? showName && nowServing.displayName
                ? `${nowServing.displayName} · ${nowServing.cabinLabel}`
                : nowServing.cabinLabel
              : status === 'loading'
                ? 'Connecting live queue…'
                : `Queue Ready · ${cabinLabel}`}
          </p>
        </section>

        <section
          aria-label="Next in Queue"
          className="lg:col-span-5 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-md h-full justify-between"
        >
          <div>
            <h2 className="font-title text-title-md text-light-on-surface">
              Next in Queue ·{' '}
              <span className="font-devanagari text-devanagari-md text-light-on-surface-variant">
                अगले टोकन
              </span>
            </h2>
          </div>
          {nextTokens.length === 0 ? (
            <div className="flex-1 flex items-center justify-center py-gutter-xl text-light-on-surface-variant font-body text-body-md">
              No patients currently waiting
            </div>
          ) : (
            <div className="divide-y divide-light-outline-variant tabular-nums">
              {nextTokens.map((item) => (
                <div
                  key={item.token}
                  className="py-gutter-md flex items-center justify-between gap-gutter-md"
                >
                  <span className="font-mono text-headline-md text-light-on-surface">
                    {item.token}
                  </span>
                  <span className="font-body text-body-md text-light-on-surface-variant">
                    {showName && item.displayName ? item.displayName : 'Waiting'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>

      {/* Quiet QR Check-In Footer */}
      {showQrFooter ? (
        <footer className="border-t border-light-outline-variant pt-gutter-md flex flex-wrap items-center justify-between gap-gutter-md">
          <p className="font-body text-body-md text-light-on-surface-variant">
            Scan QR at reception desk for self check-in ·{' '}
            <span className="font-devanagari">रिसेप्शन पर QR स्कैन करें</span>
          </p>
          <div className="px-gutter-md py-gutter-xs rounded border border-light-outline-variant bg-light-surface font-mono text-mono-sm text-light-on-surface">
            {`QR: ${qrPath}`}
          </div>
        </footer>
      ) : (
        <div className="pt-gutter-xs" />
      )}
    </div>
  );
}
