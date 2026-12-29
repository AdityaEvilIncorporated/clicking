import { SkeletonRows } from '@clinic-os/ui';
import { useEffect, useState } from 'react';
import { Offline, TITLE } from '../shared/ui';

export interface TvBoardToken {
  token: string;
  tokenNumber: number;
  displayName: string | null;
  doctorName?: string | null;
  cabinLabel?: string | null;
}

export interface TvBoardNowServing extends TvBoardToken {
  cabinLabel: string;
  doctorName?: string | null;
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
  nowServing: TvBoardNowServing | null;
  nowServingList?: TvBoardNowServing[];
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

  if (status === 'not_found' || status === 'disabled') {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-3 bg-white p-8 text-center font-soma text-[24px] text-soma-ink">
        <h1 className={TITLE}>
          {status === 'not_found' ? 'TV Screen Not Paired' : 'Waiting Room TV Inactive'}
        </h1>
        <p>
          {status === 'not_found'
            ? 'This waiting-room TV link is invalid or has been revoked by the clinic.'
            : 'Waiting Room TV display is currently turned off for this clinic.'}
        </p>
      </main>
    );
  }

  const clinicName = board?.clinic.name ?? 'Clinic Waiting Room';
  const cabinLabel = board?.clinic.cabinLabel ?? 'Cabin 1';
  const doctorDisplay = board?.clinic.doctorDisplay ?? null;
  const headerSubtitle = doctorDisplay ? `${doctorDisplay} · ${cabinLabel}` : cabinLabel;
  const showName = board?.settings.showPatientName === true;
  const showQrFooter = board?.settings.showQrFooter ?? true;
  const qrPath = board?.settings.qrCheckinPath ?? 'Ask Reception';
  const nowServing = board?.nowServing ?? null;
  const activeCabins =
    board?.nowServingList && board.nowServingList.length > 0
      ? board.nowServingList
      : nowServing
        ? [nowServing]
        : [];
  const nextTokens = (board?.nextTokens ?? []).slice(0, 5);
  const servingCaption = (item: TvBoardNowServing) => {
    const parts = [
      showName && item.displayName ? item.displayName : null,
      item.doctorName ?? null,
      item.cabinLabel,
    ].filter(Boolean);
    return parts.join(' · ');
  };

  return (
    <div
      data-tv-board={deviceCode}
      className="flex min-h-screen flex-col bg-white font-soma text-soma-ink lg:flex-row"
    >
      <main className="contents">
        <section
          aria-label="Now Serving"
          className="flex flex-[2] flex-col items-center justify-center bg-soma-pen p-8 text-center text-white"
        >
          <span className="text-[36px] leading-tight">Now Serving</span>
          <span lang="hi" className="text-[28px] leading-normal">
            अब आपकी बारी है
          </span>
          {activeCabins.length > 1 ? (
            <div
              data-testid="now-serving-grid"
              className="mt-6 grid w-full max-w-4xl gap-6 sm:grid-cols-2"
            >
              {activeCabins.map((item) => (
                <div
                  key={`${item.token}-${item.cabinLabel}`}
                  className="border-t-2 border-white/40 pt-4"
                >
                  <div className="soma-in font-soma-head text-[96px] font-bold leading-none tabular-nums">
                    {item.token}
                  </div>
                  <p className="pt-2 text-[28px] leading-tight">{servingCaption(item)}</p>
                </div>
              ))}
            </div>
          ) : (
            <>
              <div
                key={nowServing?.token ?? 'none'}
                data-testid="now-serving-token"
                className="soma-in font-soma-head text-[120px] font-bold leading-none tabular-nums md:text-[240px]"
              >
                {nowServing ? nowServing.token : '—'}
              </div>
              <p className="pt-4 text-[36px] leading-tight">
                {nowServing
                  ? servingCaption(nowServing)
                  : status === 'loading'
                    ? 'Connecting live queue…'
                    : `Queue Ready · ${cabinLabel}`}
              </p>
            </>
          )}
        </section>

        <div className="flex flex-1 flex-col gap-4 bg-soma-wash p-8">
          <header>
            <h1 className={TITLE}>{clinicName}</h1>
            <p className="text-[20px]">{headerSubtitle}</p>
            <p className="text-[20px] tabular-nums text-soma-muted">{clockLabel}</p>
          </header>
          <Offline />

          <section aria-label="Next in Queue">
            <h2 className="pb-2 text-[28px]">
              Next in Queue · <span lang="hi">अगले टोकन</span>
            </h2>
            {status === 'loading' ? (
              <SkeletonRows rows={3} label="Loading the queue" />
            ) : nextTokens.length === 0 ? (
              <p className="text-[24px] text-soma-muted">No patients currently waiting</p>
            ) : (
              <ul className="tabular-nums">
                {nextTokens.map((item) => {
                  const sub = [item.doctorName, item.cabinLabel].filter(Boolean).join(' · ');
                  return (
                    <li
                      key={item.token}
                      className="flex items-center justify-between gap-4 border-t border-soma-row py-3"
                    >
                      <span className="font-soma-head text-[52px] font-bold leading-none">
                        {item.token}
                      </span>
                      <span className="text-right text-[24px] text-soma-muted">
                        <span className="block">
                          {showName && item.displayName ? item.displayName : 'Waiting'}
                        </span>
                        {sub ? <span className="block text-[18px]">{sub}</span> : null}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {showQrFooter ? (
            <footer className="mt-auto text-[20px]">
              <p>
                Scan QR at reception desk for self check-in ·{' '}
                <span lang="hi">रिसेप्शन पर QR स्कैन करें</span>
              </p>
              <p className="break-all text-soma-muted">{`QR: ${qrPath}`}</p>
            </footer>
          ) : null}
        </div>
      </main>
    </div>
  );
}
