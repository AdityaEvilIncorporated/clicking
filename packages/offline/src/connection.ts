/*
 * The one answer to "is there internet?" (docs/OFFLINE.md). `navigator.onLine` is true on Wi-Fi
 * without internet, so a call to our own API that fails or hangs is checked with /api/health.
 * Without `installConnection()` (tests, single components) only the browser's own word counts.
 */

const HEALTH = '/api/health';
const HEALTH_TIMEOUT_MS = 5_000;
/** A call may take long (a recording, a report): after this the server is asked if it is there. */
export const SLOW_MS = 4_000;
const ASK_AGAIN_MS = [5_000, 10_000, 20_000, 40_000, 60_000] as const;

type Fetch = typeof fetch;

let ask: Fetch | null = null;
let serverGone = false;
let asking: Promise<boolean> | null = null;
let failures = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const browserOffline = (): boolean =>
  typeof navigator !== 'undefined' && navigator.onLine === false;

export const isOffline = (): boolean => serverGone || browserOffline();

export function subscribeConnection(onChange: () => void): () => void {
  listeners.add(onChange);
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

/** Runs `back` each time the server can be reached again. */
export function onBackOnline(back: () => void): () => void {
  let was = isOffline();
  return subscribeConnection(() => {
    const now = isOffline();
    if (was && !now) back();
    was = now;
  });
}

function setServerGone(next: boolean): void {
  if (next === serverGone) return;
  serverGone = next;
  for (const fn of [...listeners]) fn();
}

/** Did our server itself answer? A bare 502 to 504 or a 52x comes from something in front of it. */
export async function serverAnswered(res: Response): Promise<boolean> {
  if (res.status === 502 || res.status === 504 || res.status >= 520) return false;
  if (res.status !== 503) return true;
  const body: unknown = await res
    .clone()
    .json()
    .catch(() => null);
  return body !== null;
}

/** Asks /api/health, once at a time, and sets the shared state by the answer. */
export function checkServer(): Promise<boolean> {
  if (!ask) return Promise.resolve(!browserOffline());
  if (asking) return asking;
  const send = ask;
  const answer = (async () => {
    let there = false;
    if (!browserOffline()) {
      try {
        const res = await send(HEALTH, {
          cache: 'no-store',
          credentials: 'omit',
          signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
        });
        there = await serverAnswered(res);
      } catch {
        there = false;
      }
    }
    clearTimeout(timer);
    if (there) {
      failures = 0;
      setServerGone(false);
    } else {
      timer = setTimeout(
        () => void checkServer(),
        ASK_AGAIN_MS[Math.min(failures, ASK_AGAIN_MS.length - 1)],
      );
      failures += 1;
      setServerGone(true);
    }
    return there;
  })();
  asking = answer;
  void answer.finally(() => {
    asking = null;
  });
  return answer;
}

/** The app's fetch, which notices when our own API can't be reached. It changes no answer. */
export function withConnection(send: Fetch): Fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, window.location.origin);
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) {
      return send(input, init);
    }
    const slow = setTimeout(() => void checkServer(), SLOW_MS);
    try {
      const res = await send(input, init);
      if (!(await serverAnswered(res))) void checkServer();
      else if (serverGone && !browserOffline()) void checkServer();
      return res;
    } catch (err) {
      // A call that the page itself gave up on says nothing about the internet.
      if (err instanceof TypeError) void checkServer();
      throw err;
    } finally {
      clearTimeout(slow);
    }
  };
}

/** Once, at the start of the app, before anything else wraps `window.fetch`. */
export function installConnection(): void {
  ask = window.fetch.bind(window);
  window.fetch = withConnection(ask);
  window.addEventListener('offline', () => void checkServer());
  window.addEventListener('online', () => void checkServer());
  if (browserOffline()) void checkServer();
}
