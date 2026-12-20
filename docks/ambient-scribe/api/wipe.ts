import type { ObjectStorage } from '@clinic-os/station/storage';
import {
  AUDIO_ROOT,
  parseAudioKey,
  sessionOfKey,
  sessionPrefix,
  sweptMarkerKey,
} from './keys';
import type { SweepAudit } from './repo';

/*
 * The 5-minute audio wipe (AGENTS A1.3). Three layers:
 *   1. Immediate: Finish deletes the session's audio as soon as extraction settles (success or
 *      not); Discard deletes it at once. Both write an audit_logs row as the signed-in user.
 *   2. Workers Cron sweeper, every minute (runSweep): anything whose Finish marker is older than
 *      FINISH_GRACE_MS, or whose recording went idle for IDLE_MS, is deleted and audited
 *      (actor = system). With a one-minute cron, audio is gone ≤ 5 min after Finish even if the
 *      Finish request died half way.
 *   3. GCS lifecycle rule on the bucket: delete scribe-audio/ objects older than 1 day (owner
 *      sets it once; docs in the dock README). Backstop only, if the cron itself stops.
 * Markers are deleted last, so a wipe that fails half way is retried on the next run.
 */

/** Grace after Finish for extraction to read the audio; the sweeper deletes after this. */
export const FINISH_GRACE_MS = 3 * 60_000;
/** Unfinished sessions with no upload for this long are abandoned (the SQL check allows ≥ 20 min). */
export const IDLE_MS = 21 * 60_000;
/** Most sessions handled per cron run (each costs ~2 storage calls; Workers Free: 50 per run). */
export const MAX_SESSIONS_PER_SWEEP = 15;

/** Deletes every object of the session, markers last. Returns how many objects were deleted. */
export async function deleteSessionAudio(
  storage: ObjectStorage,
  clinicId: string,
  sessionId: string,
  opts: { keepMarkers?: boolean } = {},
): Promise<{ deleted: number; markers: string[] }> {
  const keys = await storage.list(sessionPrefix(clinicId, sessionId));
  const isMarker = (k: string) => {
    const p = parseAudioKey(k);
    return p !== null && p.kind !== 'bundle';
  };
  const audio = keys.filter((k) => !isMarker(k));
  const markers = keys.filter(isMarker);
  for (const k of audio) await storage.delete(k);
  if (!opts.keepMarkers) for (const k of markers) await storage.delete(k);
  return { deleted: audio.length, markers: opts.keepMarkers ? markers : [] };
}

export interface SweepResult {
  /** Sessions whose audio was deleted this run. */
  wiped: number;
  /** Audio objects deleted. */
  objects: number;
  /** Sessions skipped because they are still inside their grace/idle window. */
  pending: number;
  /** Audits that failed (markers kept, retried next run). */
  auditErrors: number;
  /** Audits the database refused (not due per its own clock, or no session row). */
  auditRefused: number;
  /** Due sessions left for the next run (MAX_SESSIONS_PER_SWEEP). */
  deferred: number;
  /** Keys under scribe-audio/ that this dock did not write (deleted, never audited: no session). */
  strays: number;
}

interface Group {
  clinicId: string;
  sessionId: string;
  audio: string[];
  markers: string[];
  finishedAt: number | null;
  sweptAt: number | null;
  lastWriteAt: number | null;
}

/**
 * One sweeper run. Decides from object keys alone (ids + epoch ms), so it works with the database
 * down: the audio is deleted first and the audit is written after; if the audit fails, a marker
 * stays and the audit is retried on the next run. Logs nothing (the caller logs the counts).
 */
export async function runSweep(deps: {
  storage: ObjectStorage;
  audit: SweepAudit;
  now?: () => number;
  maxSessions?: number;
}): Promise<SweepResult> {
  const now = (deps.now ?? Date.now)();
  const max = deps.maxSessions ?? MAX_SESSIONS_PER_SWEEP;
  const result: SweepResult = {
    wiped: 0,
    objects: 0,
    pending: 0,
    auditErrors: 0,
    auditRefused: 0,
    deferred: 0,
    strays: 0,
  };

  const groups = new Map<string, Group>();
  for (const key of await deps.storage.list(AUDIO_ROOT)) {
    const owner = sessionOfKey(key);
    if (!owner) {
      // Not in the session layout at all: not ours to keep. Audio may still be in it, so delete.
      await deps.storage.delete(key);
      result.strays += 1;
      continue;
    }
    const id = `${owner.clinicId}/${owner.sessionId}`;
    let g = groups.get(id);
    if (!g) {
      g = { ...owner, audio: [], markers: [], finishedAt: null, sweptAt: null, lastWriteAt: null };
      groups.set(id, g);
    }
    const p = parseAudioKey(key);
    if (p?.kind === 'finished') {
      g.markers.push(key);
      g.finishedAt = Math.min(g.finishedAt ?? p.atMs, p.atMs);
    } else if (p?.kind === 'swept') {
      g.markers.push(key);
      g.sweptAt = p.atMs;
    } else {
      // Bundles, and unknown file names inside a session folder (treated as audio).
      g.audio.push(key);
      if (p) g.lastWriteAt = Math.max(g.lastWriteAt ?? p.atMs, p.atMs);
    }
  }

  let handled = 0;
  for (const g of groups.values()) {
    let reason: 'sweeper_finished' | 'sweeper_idle' | 'orphan' | null = null;
    if (g.finishedAt !== null) {
      if (now - g.finishedAt >= FINISH_GRACE_MS) reason = 'sweeper_finished';
    } else if (g.sweptAt !== null) {
      reason = 'sweeper_idle';
    } else if (g.lastWriteAt === null) {
      reason = 'orphan';
    } else if (now - g.lastWriteAt >= IDLE_MS) {
      reason = 'sweeper_idle';
    }
    if (!reason) {
      result.pending += 1;
      continue;
    }
    if (handled >= max) {
      result.deferred += 1;
      continue;
    }
    handled += 1;

    for (const k of g.audio) await deps.storage.delete(k);
    result.objects += g.audio.length;
    if (g.audio.length > 0) result.wiped += 1;

    let audited = false;
    try {
      const ok = await deps.audit.recordSweep({
        clinicId: g.clinicId,
        sessionId: g.sessionId,
        reason,
        objects: g.audio.length,
      });
      if (!ok) result.auditRefused += 1;
      audited = true;
    } catch {
      result.auditErrors += 1;
    }

    if (audited) {
      for (const k of g.markers) await deps.storage.delete(k);
    } else if (g.markers.length === 0) {
      // Keep a trace so the audit is retried next run (the audio itself is already gone).
      await deps.storage.put(sweptMarkerKey(g.clinicId, g.sessionId, now), '', {
        contentType: 'text/plain',
      });
    }
  }
  return result;
}
