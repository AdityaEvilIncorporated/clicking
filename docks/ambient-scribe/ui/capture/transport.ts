import { isGoogleRefusal, type GoogleRefusal } from '@clinic-os/scribe/google';

/*
 * HTTP client for /api/d/ambient-scribe/* (T-020). Errors are reduced to codes: no response body
 * text, audio or ids ever reach the console.
 */

export const API_BASE = '/api/d/ambient-scribe';

export type UploadOutcome =
  | { ok: true }
  /** Retry later (offline, timeout, 5xx, 429). */
  | { ok: false; retry: true; status: number }
  /** The server will never take this chunk (session closed/wiped, encounter gone, bad request). */
  | { ok: false; retry: false; status: number; code: string };

export type FinishOutcome =
  | { ok: true; draft: unknown }
  | { ok: false; retry: true; status: number }
  | { ok: false; retry: false; status: number; code: string; missing?: number[] };

/** The server refused this recording and wiped what it held (403, T-065). */
export const REFUSAL_CODES = ['consent_required', 'scribe_not_live', 'role_not_allowed'] as const;
export type RefusalCode = (typeof REFUSAL_CODES)[number] | GoogleRefusal;
export const isRefusalCode = (code: string): code is RefusalCode =>
  (REFUSAL_CODES as readonly string[]).includes(code) || isGoogleRefusal(code);

export interface ScribeTransport {
  putChunk(
    encounterId: string,
    sessionId: string,
    seq: number,
    bytes: Uint8Array,
  ): Promise<UploadOutcome>;
  finish(encounterId: string, sessionId: string, seqs: readonly number[]): Promise<FinishOutcome>;
  discard(encounterId: string, sessionId: string): Promise<boolean>;
  /**
   * Tells the server the session is still open (every 60 s, recording or paused), so the sweeper
   * keeps its audio. 'closed': the server already wiped it; 'later': offline/5xx/no session yet.
   * A refusal code: the session may not go on (consent withdrawn, scribe off, wrong role).
   */
  keepalive(
    encounterId: string,
    sessionId: string,
  ): Promise<'ok' | 'closed' | 'later' | RefusalCode>;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function codeOf(res: Response): Promise<{ code: string; missing?: number[] }> {
  try {
    const body = (await res.json()) as { error?: unknown; missing?: unknown };
    const code = typeof body.error === 'string' ? body.error : `http_${res.status}`;
    const missing = Array.isArray(body.missing)
      ? body.missing.filter((n): n is number => Number.isInteger(n))
      : undefined;
    return missing ? { code, missing } : { code };
  } catch {
    return { code: `http_${res.status}` };
  }
}

const retryable = (status: number) =>
  status === 0 || status === 408 || status === 429 || status >= 500;

export function createFetchTransport(
  opts: { base?: string; fetch?: FetchLike; timeoutMs?: number } = {},
): ScribeTransport {
  const base = opts.base ?? API_BASE;
  const f: FetchLike = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs = opts.timeoutMs ?? 30_000;

  const call = async (
    path: string,
    init: RequestInit,
    timeout = timeoutMs,
  ): Promise<Response | null> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      return await f(`${base}${path}`, {
        ...init,
        signal: ctrl.signal,
        credentials: 'same-origin',
      });
    } catch {
      return null; // offline, DNS, abort: retry later
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    async putChunk(encounterId, sessionId, seq, bytes) {
      const res = await call(`/encounters/${encounterId}/chunks`, {
        method: 'POST',
        headers: {
          'content-type': 'audio/webm',
          'x-scribe-session': sessionId,
          'x-scribe-seq': String(seq),
        },
        body: new Uint8Array(bytes),
      });
      if (!res) return { ok: false, retry: true, status: 0 };
      if (res.ok) {
        await res.body?.cancel();
        return { ok: true };
      }
      if (retryable(res.status)) {
        await res.body?.cancel();
        return { ok: false, retry: true, status: res.status };
      }
      return { ok: false, retry: false, status: res.status, ...(await codeOf(res)) };
    },

    async finish(encounterId, sessionId, seqs) {
      // Extraction runs inside this request, so allow it longer than an upload.
      const res = await call(
        `/encounters/${encounterId}/finish`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, seqs }),
        },
        180_000,
      );
      if (!res) return { ok: false, retry: true, status: 0 };
      if (res.ok) {
        const body = (await res.json()) as { draft?: unknown };
        return { ok: true, draft: body.draft ?? null };
      }
      if (retryable(res.status) && res.status !== 502 && res.status !== 503) {
        await res.body?.cancel();
        return { ok: false, retry: true, status: res.status };
      }
      const failure = await codeOf(res);
      // The server could not check the scribe gate and kept the session: ask again.
      if (failure.code === 'gate_unavailable') return { ok: false, retry: true, status: 503 };
      return { ok: false, retry: false, status: res.status, ...failure };
    },

    async keepalive(encounterId, sessionId) {
      const res = await call(`/encounters/${encounterId}/sessions/${sessionId}/keepalive`, {
        method: 'POST',
      });
      if (!res) return 'later';
      if (res.status === 403) {
        const { code } = await codeOf(res);
        return isRefusalCode(code) ? code : 'later';
      }
      await res.body?.cancel();
      if (res.ok) return 'ok';
      return res.status === 409 ? 'closed' : 'later';
    },

    async discard(encounterId, sessionId) {
      const res = await call(`/encounters/${encounterId}/sessions/${sessionId}`, {
        method: 'DELETE',
      });
      if (!res) return false;
      await res.body?.cancel();
      return res.ok || res.status === 404;
    },
  };
}
