import type { ObjectStorage } from '@clinic-os/station/storage';
import { AUDIO_ROOT, parseAudioKey, sessionOfKey, sessionPrefix, sweptMarkerKey } from './keys';
import { limitStorage } from './limits';
import { recordingKeys, type RecordingKeys } from './recording-keys';
import type { SweepAudit } from './repo';

/*
 * The 5-minute audio wipe (AGENTS A1.3). Three layers:
 *   1. Immediate: Finish deletes the session's audio as soon as extraction settles (success or
 *      not); Discard deletes it at once. Both write an audit_logs row as the signed-in user.
 *   2. Workers Cron sweeper, every minute (runSweep): anything whose Finish marker is older than
 *      FINISH_GRACE_MS, or whose browser has been silent (no chunk, no keepalive) for IDLE_MS, is
 *      deleted and audited (actor = system). With a one-minute cron, audio is gone ≤ 5 min after
 *      Finish even if the Finish request died half way, and ≤ 5 min after the last contact when
 *      the browser never sends Finish (tab closed, laptop asleep, network gone).
 *   3. GCS lifecycle rule on the bucket: delete scribe-audio/ objects older than 1 day (owner
 *      sets it once; docs in the dock README). Backstop only, if the cron itself stops.
 * Markers are deleted last, so a wipe that fails half way is retried on the next run.
 *
 * Layers 1 and 2 destroy the recording's own key before they delete anything (recording-keys.ts),
 * so bytes that a disk still holds after the deletion can't be opened (T-136).
 */

/** Grace after Finish for extraction to read the audio; the sweeper deletes after this. */
export const FINISH_GRACE_MS = 3 * 60_000;
/**
 * Unfinished sessions with no chunk and no keepalive for this long are abandoned. The browser
 * sends a keepalive every KEEPALIVE_MS while the session is open (recording or paused), so a
 * live session never gets here, not even when two keepalives in a row are lost. With the one-minute
 * cron this leaves 30 s of the 5 minutes for the run itself (T-127). The SQL check allows ≥ 3 min
 * (clock slack between Worker and DB).
 */
export const IDLE_MS = 3.5 * 60_000;
/** The law (AGENTS A1.3): no audio this long after the last contact. A run that finds some says so. */
export const AUDIO_LIMIT_MS = 5 * 60_000;
/** How often an open session tells the server it is still there. */
export const KEEPALIVE_MS = 60_000;
/** Most sessions handled per cron run (each costs ~2 storage calls; Workers Free: 50 per run). */
export const MAX_SESSIONS_PER_SWEEP = 15;

/**
 * Destroys the session's key, then deletes every object, markers last. Returns how many objects
 * were deleted.
 */
export async function deleteSessionAudio(
  storage: ObjectStorage,
  clinicId: string,
  sessionId: string,
  opts: { keepMarkers?: boolean; keys?: RecordingKeys } = {},
): Promise<{ deleted: number; markers: string[] }> {
  (opts.keys ?? recordingKeys).destroy(clinicId, sessionId);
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
  /** Sessions whose audio was still there more than AUDIO_LIMIT_MS after the last contact. */
  late: number;
}

interface Group {
  clinicId: string;
  sessionId: string;
  audio: string[];
  markers: string[];
  finishedAt: number | null;
  sweptAt: number | null;
  /** Newest bundle write (null: no audio object in the layout). */
  lastWriteAt: number | null;
  /** Newest bundle write or keepalive. */
  lastSeenAt: number | null;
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
  /** Defaults to the API's own keys. */
  keys?: RecordingKeys;
}): Promise<SweepResult> {
  const now = (deps.now ?? Date.now)();
  const storage = limitStorage(deps.storage);
  const max = deps.maxSessions ?? MAX_SESSIONS_PER_SWEEP;
  const keys = deps.keys ?? recordingKeys;
  keys.expire();
  const result: SweepResult = {
    wiped: 0,
    objects: 0,
    pending: 0,
    auditErrors: 0,
    auditRefused: 0,
    deferred: 0,
    strays: 0,
    late: 0,
  };

  const groups = new Map<string, Group>();
  for (const key of await storage.list(AUDIO_ROOT)) {
    const owner = sessionOfKey(key);
    if (!owner) {
      // Not in the session layout at all: not ours to keep. Audio may still be in it, so delete.
      await storage.delete(key);
      result.strays += 1;
      continue;
    }
    const id = `${owner.clinicId}/${owner.sessionId}`;
    let g = groups.get(id);
    if (!g) {
      g = {
        ...owner,
        audio: [],
        markers: [],
        finishedAt: null,
        sweptAt: null,
        lastWriteAt: null,
        lastSeenAt: null,
      };
      groups.set(id, g);
    }
    const p = parseAudioKey(key);
    if (p?.kind === 'finished') {
      g.markers.push(key);
      g.finishedAt = Math.min(g.finishedAt ?? p.atMs, p.atMs);
    } else if (p?.kind === 'swept') {
      g.markers.push(key);
      g.sweptAt = p.atMs;
    } else if (p?.kind === 'alive') {
      g.markers.push(key);
      g.lastSeenAt = Math.max(g.lastSeenAt ?? p.atMs, p.atMs);
    } else {
      // Bundles, and unknown file names inside a session folder (treated as audio).
      g.audio.push(key);
      if (p) {
        g.lastWriteAt = Math.max(g.lastWriteAt ?? p.atMs, p.atMs);
        g.lastSeenAt = Math.max(g.lastSeenAt ?? p.atMs, p.atMs);
      }
    }
  }

  type Reason = 'sweeper_finished' | 'sweeper_idle' | 'orphan';
  const due: { g: Group; reason: Reason; since: number }[] = [];
  for (const g of groups.values()) {
    const lastContactAt = Math.max(g.lastSeenAt ?? 0, g.finishedAt ?? 0);
    if (g.audio.length > 0 && lastContactAt > 0 && now - lastContactAt > AUDIO_LIMIT_MS) {
      result.late += 1;
    }
    let reason: Reason | null = null;
    if (g.finishedAt !== null) {
      if (now - g.finishedAt >= FINISH_GRACE_MS) reason = 'sweeper_finished';
    } else if (g.sweptAt !== null) {
      reason = 'sweeper_idle';
    } else if (g.lastSeenAt === null) {
      reason = 'orphan';
    } else if (now - g.lastSeenAt >= IDLE_MS) {
      reason = g.lastWriteAt === null ? 'orphan' : 'sweeper_idle';
    }
    if (!reason) {
      result.pending += 1;
      continue;
    }
    // Oldest first, so when a run is capped the audio closest to (or past) its deadline goes now.
    due.push({ g, reason, since: g.finishedAt ?? g.sweptAt ?? g.lastSeenAt ?? 0 });
  }
  due.sort((a, b) => a.since - b.since);
  result.deferred = Math.max(0, due.length - max);

  for (const { g, reason } of due.slice(0, max)) {
    keys.destroy(g.clinicId, g.sessionId);
    for (const k of g.audio) await storage.delete(k);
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
      for (const k of g.markers) await storage.delete(k);
    } else if (g.markers.length === 0) {
      // Keep a trace so the audit is retried next run (the audio itself is already gone).
      await storage.put(sweptMarkerKey(g.clinicId, g.sessionId, now), '', {
        contentType: 'text/plain',
      });
    }
  }
  return result;
}
