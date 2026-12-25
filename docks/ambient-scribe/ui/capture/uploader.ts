import type { ChunkBuffer } from './buffer';
import type { ScribeTransport } from './transport';

/*
 * Ships buffered chunks in seq order with retry and exponential backoff (T-020). A chunk is
 * deleted from IndexedDB as soon as the server confirms it. Uploads are idempotent on
 * (sessionId, seq), so a retry after a lost response, or after a reload, is harmless.
 */

export const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000] as const;

export type DrainResult =
  /** Every buffered chunk is on the server. */
  | { kind: 'drained' }
  /** Stopped: the server will never accept this session's audio (closed, wiped, not found). */
  | { kind: 'rejected'; code: string }
  /** Gave up because `until` passed or the caller aborted. */
  | { kind: 'stopped' };

export interface UploaderDeps {
  buffer: ChunkBuffer;
  transport: ScribeTransport;
  /** Resolves after ms, or earlier when the browser comes back online. */
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  onProgress?: (pending: number) => void;
  /** The server took a chunk that was sent at `sentAt`. */
  onContact?: (sessionId: string, sentAt: number) => void;
}

export function backoffDelay(attempt: number): number {
  return BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)] ?? 30_000;
}

/** Uploads everything buffered for the session, oldest first. One drain per session at a time. */
export async function drainSession(
  deps: UploaderDeps,
  sessionId: string,
  opts: { until?: number; signal?: { aborted: boolean } } = {},
): Promise<DrainResult> {
  let attempt = 0;
  for (;;) {
    if (opts.signal?.aborted) return { kind: 'stopped' };
    const session = await deps.buffer.getSession(sessionId);
    if (!session?.key) return { kind: 'rejected', code: 'session_gone' };
    const pending = await deps.buffer.pendingSeqs(sessionId);
    deps.onProgress?.(pending.length);
    const seq = pending[0];
    if (seq === undefined) return { kind: 'drained' };
    if (opts.until !== undefined && deps.now() >= opts.until) return { kind: 'stopped' };

    const bytes = await deps.buffer.readChunk(sessionId, seq);
    if (!bytes) {
      await deps.buffer.deleteChunk(sessionId, seq);
      continue;
    }
    const sentAt = deps.now();
    const out = await deps.transport.putChunk(session.encounterId, sessionId, seq, bytes);
    if (out.ok) {
      attempt = 0;
      deps.onContact?.(sessionId, sentAt);
      await deps.buffer.deleteChunk(sessionId, seq);
      const fresh = await deps.buffer.getSession(sessionId);
      if (fresh && !fresh.uploadedSeqs.includes(seq)) {
        await deps.buffer.updateSession(sessionId, {
          uploadedSeqs: [...fresh.uploadedSeqs, seq].sort((a, b) => a - b),
          lastContactAt: sentAt,
        });
      }
      continue;
    }
    if (!out.retry) return { kind: 'rejected', code: out.code };
    const wait = backoffDelay(attempt);
    attempt += 1;
    if (opts.until !== undefined && deps.now() + wait > opts.until) {
      await deps.sleep(Math.max(0, opts.until - deps.now()));
      return { kind: 'stopped' };
    }
    await deps.sleep(wait);
  }
}
