/*
 * Storage layout for consultation audio (AGENTS A1.3, A1.4). Keys hold ids and times only, never
 * names or phone numbers:
 *
 *   scribe-audio/<clinicId>/<sessionId>/a-<lastWriteMs>.bin       the session's audio bundle
 *   scribe-audio/<clinicId>/<sessionId>/m-finished-<finishedMs>   wipe marker (Finish/Discard)
 *   scribe-audio/<clinicId>/<sessionId>/m-swept-<ms>              sweeper retry marker
 *   scribe-audio/<clinicId>/<sessionId>/m-alive-<ms>              last keepalive (session still open)
 *
 * Times are 13-digit epoch milliseconds so the cron sweeper can decide what is due from a single
 * list call, without reading any database (the wipe must work even when the DB is down).
 */

export const AUDIO_ROOT = 'scribe-audio/';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID.test(v);
}

function ms13(ms: number): string {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 9_999_999_999_999) {
    throw new RangeError('timestamp out of range');
  }
  return String(ms).padStart(13, '0');
}

export function sessionPrefix(clinicId: string, sessionId: string): string {
  if (!isUuid(clinicId) || !isUuid(sessionId))
    throw new TypeError('clinic and session must be uuids');
  return `${AUDIO_ROOT}${clinicId}/${sessionId}/`;
}

export const bundleKey = (clinicId: string, sessionId: string, writtenAtMs: number): string =>
  `${sessionPrefix(clinicId, sessionId)}a-${ms13(writtenAtMs)}.bin`;

export const finishedMarkerKey = (clinicId: string, sessionId: string, atMs: number): string =>
  `${sessionPrefix(clinicId, sessionId)}m-finished-${ms13(atMs)}`;

export const sweptMarkerKey = (clinicId: string, sessionId: string, atMs: number): string =>
  `${sessionPrefix(clinicId, sessionId)}m-swept-${ms13(atMs)}`;

export const aliveMarkerKey = (clinicId: string, sessionId: string, atMs: number): string =>
  `${sessionPrefix(clinicId, sessionId)}m-alive-${ms13(atMs)}`;

export type AudioKeyKind = 'bundle' | 'finished' | 'swept' | 'alive';

export interface ParsedAudioKey {
  clinicId: string;
  sessionId: string;
  kind: AudioKeyKind;
  atMs: number;
}

const KEY_RE =
  /^scribe-audio\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/(?:a-(\d{13})\.bin|m-finished-(\d{13})|m-swept-(\d{13})|m-alive-(\d{13}))$/;

/** Parses a key written by this dock; null for anything else. */
export function parseAudioKey(key: string): ParsedAudioKey | null {
  const m = KEY_RE.exec(key);
  if (!m) return null;
  const [, clinicId, sessionId, bundle, finished, swept, alive] = m;
  if (!isUuid(clinicId) || !isUuid(sessionId)) return null;
  const raw = bundle ?? finished ?? swept ?? alive;
  const kind: AudioKeyKind = bundle ? 'bundle' : finished ? 'finished' : swept ? 'swept' : 'alive';
  return { clinicId, sessionId, kind, atMs: Number(raw) };
}

/** Clinic and session ids of any key under the session layout, even an unknown file name. */
export function sessionOfKey(key: string): { clinicId: string; sessionId: string } | null {
  const m = /^scribe-audio\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/[^/]+$/.exec(key);
  if (!m || !isUuid(m[1]) || !isUuid(m[2])) return null;
  return { clinicId: m[1], sessionId: m[2] };
}
