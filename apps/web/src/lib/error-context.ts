// Captures the last API 5xx or network error reference (ZERO PHI/PII: only path, status, support_ref, timestamp).
// Never captures request/response bodies, query strings, headers, or patient identifiers.

export interface LastApiError {
  path: string;
  status: number;
  supportRef: string | null;
  at: number;
}

const RECENT_MS = 2 * 60_000;

let installed = false;
let lastError: LastApiError | null = null;
const listeners = new Set<(err: LastApiError | null) => void>();

function notify(): void {
  for (const fn of listeners) fn(lastError);
}

function cleanPath(raw: string): string {
  try {
    const url = raw.startsWith('http')
      ? new URL(raw)
      : new URL(raw, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    return url.pathname.slice(0, 200);
  } catch {
    return (raw.split(/[?#]/, 1)[0] ?? '').slice(0, 200);
  }
}

function recordError(entry: LastApiError): void {
  lastError = entry;
  notify();
}

export function clearLastApiError(): void {
  if (!lastError) return;
  lastError = null;
  notify();
}

export function getLastApiError(maxAgeMs = RECENT_MS): LastApiError | null {
  if (!lastError) return null;
  if (Date.now() - lastError.at > maxAgeMs) return null;
  return lastError;
}

export function subscribeApiError(listener: (err: LastApiError | null) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Wraps window.fetch once so API 5xx/network failures remember only { path, status, supportRef, at }. */
export function installApiErrorCapture(): void {
  if (installed || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  installed = true;
  const originalFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const path = cleanPath(urlStr);
    const isApi = path.startsWith('/api/') && !path.startsWith('/api/support/');
    try {
      const res = await originalFetch(input, init);
      if (isApi && res.status >= 500) {
        let supportRef: string | null = null;
        try {
          const clone = res.clone();
          const ct = clone.headers.get('content-type') ?? '';
          if (ct.includes('json')) {
            const body = (await clone.json()) as { support_ref?: unknown };
            if (typeof body.support_ref === 'string' && body.support_ref.trim()) {
              supportRef = body.support_ref.trim().slice(0, 40);
            }
          }
        } catch {
          // Ignore non-JSON or unreadable error bodies.
        }
        recordError({ path, status: res.status, supportRef, at: Date.now() });
      }
      return res;
    } catch (err) {
      if (isApi) {
        recordError({ path, status: 0, supportRef: null, at: Date.now() });
      }
      throw err;
    }
  };
}
