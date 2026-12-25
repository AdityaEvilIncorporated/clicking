import type { BufferedSession, ChunkBuffer } from './buffer';
import type { ScribeTransport } from './transport';

/*
 * Browser-side retention (AGENTS A1.3), run on every app load (ui/index.ts) and again before a
 * recorder restores a session. Whatever page the doctor opens first, this clears:
 *  - tombstones of discarded sessions (and tells the server to wipe, until it confirms);
 *  - sessions finished ≥ FINISH_UPLOAD_WINDOW_MS ago (their upload window is over);
 *  - unfinished sessions with no activity for ABANDONED_MS: the server's sweeper wipes such a
 *    session 3.5 min after its last contact, so their buffered chunks could never be used.
 */

export const FINISH_UPLOAD_WINDOW_MS = 5 * 60_000;
export const ABANDONED_MS = 10 * 60_000;
/**
 * The server deletes its part of a recording after 3.5 minutes without contact (IDLE_MS in
 * api/wipe.ts; its job runs every minute, so 4 to 4.5 at most). A little before that the recording
 * can no longer be completed, so this side stops it and deletes its own part too (T-141).
 */
export const CUT_OFF_MS = 3.25 * 60_000;

/** The server has part of this recording and has not been reached for too long to add the rest. */
export const isCutOff = (lastContactAt: number | undefined, now: number): boolean =>
  lastContactAt !== undefined && now - lastContactAt >= CUT_OFF_MS;

export interface ExpiryDeps {
  buffer: ChunkBuffer;
  transport: Pick<ScribeTransport, 'discard'>;
  now: number;
}

export const lastActivity = (s: BufferedSession): number => s.lastActivityAt ?? s.startedAt;

/** Clears our copy; with `tellServer`, keeps a tombstone until the server confirms its wipe. */
export async function wipeLocalSession(
  deps: Omit<ExpiryDeps, 'now'> & { now: number },
  session: BufferedSession,
  tellServer: boolean,
): Promise<void> {
  if (!tellServer) {
    await deps.buffer.clearSession(session.sessionId);
    return;
  }
  await deps.buffer.clearSession(session.sessionId, { keepTombstone: true, now: deps.now });
  if (await deps.transport.discard(session.encounterId, session.sessionId)) {
    await deps.buffer.clearSession(session.sessionId);
  }
}

/** Returns the sessions still worth keeping (not expired). */
export async function sweepExpiredSessions(deps: ExpiryDeps): Promise<BufferedSession[]> {
  const keep: BufferedSession[] = [];
  for (const s of await deps.buffer.listSessions()) {
    if (s.status === 'discarded') {
      if (await deps.transport.discard(s.encounterId, s.sessionId))
        await deps.buffer.clearSession(s.sessionId);
      continue;
    }
    if (s.finishedAt !== null && deps.now - s.finishedAt >= FINISH_UPLOAD_WINDOW_MS) {
      await wipeLocalSession(deps, s, true);
      continue;
    }
    if (s.status === 'recording' && deps.now - lastActivity(s) >= ABANDONED_MS) {
      await wipeLocalSession(deps, s, true);
      continue;
    }
    keep.push(s);
  }
  return keep;
}

/** App-load hook: opens the buffer, clears what expired, closes it. Never throws, logs nothing. */
export async function runExpiryOnLoad(): Promise<void> {
  if (typeof indexedDB === 'undefined' || typeof crypto === 'undefined' || !crypto.subtle) return;
  try {
    const [{ openChunkBuffer }, { createFetchTransport }] = await Promise.all([
      import('./buffer'),
      import('./transport'),
    ]);
    const buffer = await openChunkBuffer();
    try {
      await sweepExpiredSessions({ buffer, transport: createFetchTransport(), now: Date.now() });
    } finally {
      buffer.close();
    }
  } catch {
    // IndexedDB blocked or unavailable: the recorder retries on its next load.
  }
}
