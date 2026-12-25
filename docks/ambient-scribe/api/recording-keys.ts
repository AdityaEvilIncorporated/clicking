import {
  decryptObject,
  encryptObject,
  generateStorageKey,
  type StorageKey,
} from '@clinic-os/station/storage';
import { sessionPrefix } from './keys';

/*
 * One random key per recording, only in this process's memory (T-136).
 *
 * A deleted row or file can stay on a disk for days: in Postgres' write-ahead log and table files,
 * or inside a storage provider. The key that locks the stored files is on the same server, so it
 * alone does not protect a deleted recording. Each bundle is therefore locked with the recording's
 * own key first. That key is never written, sent or logged, and a wipe drops it before it deletes
 * the files. What is left on a disk can't be opened by anybody.
 *
 * The cost: when the API restarts, every recording in progress is lost. The server then has the
 * session but not its key (`knows` is false), wipes it and tells the browser, which stops recording
 * and lets the doctor type. For the same reason the API must run as ONE process (D-053): a second
 * one would take the first one's recordings for lost.
 */

/**
 * Longer than any session can live (MAX_OPEN_MS, then the sweeper's 5 minutes). Ends a key whose
 * recording was never wiped here.
 */
export const MAX_KEY_AGE_MS = 2 * 60 * 60_000;

export const BUNDLE_CONTENT_TYPE = 'application/octet-stream';

export interface RecordingKeys {
  /** False: this process never had a key for the session, so it started after the recording did. */
  knows(clinicId: string, sessionId: string): boolean;
  /** The session's key, made on its first piece. Null once it is destroyed: it never gets another. */
  forUpload(clinicId: string, sessionId: string): Promise<StorageKey | null>;
  /** The session's key, or null when it is destroyed or was never here. */
  get(clinicId: string, sessionId: string): Promise<StorageKey | null>;
  destroy(clinicId: string, sessionId: string): void;
  /** Forgets sessions older than MAX_KEY_AGE_MS. Needs no storage and no database. */
  expire(): void;
}

export function createRecordingKeys(now: () => number = Date.now): RecordingKeys {
  /** `key` null: destroyed. The entry stays, so that a wiped session isn't taken for a lost one. */
  const sessions = new Map<string, { key: Promise<StorageKey> | null; since: number }>();
  const idOf = sessionPrefix;
  const expire = () => {
    const oldest = now() - MAX_KEY_AGE_MS;
    for (const [id, s] of sessions) if (s.since < oldest) sessions.delete(id);
  };
  return {
    knows: (clinicId, sessionId) => sessions.has(idOf(clinicId, sessionId)),
    async forUpload(clinicId, sessionId) {
      const id = idOf(clinicId, sessionId);
      let s = sessions.get(id);
      if (!s) {
        expire();
        s = { key: generateStorageKey(), since: now() };
        sessions.set(id, s);
      }
      return s.key;
    },
    async get(clinicId, sessionId) {
      return sessions.get(idOf(clinicId, sessionId))?.key ?? null;
    },
    destroy(clinicId, sessionId) {
      const s = sessions.get(idOf(clinicId, sessionId));
      if (s) s.key = null;
    },
    expire,
  };
}

/** The API's keys. Requests and the every-minute sweeper run in the same process and share them. */
export const recordingKeys = createRecordingKeys();

/** Locks a bundle for the storage key it is written under. */
export const lockBundle = (key: StorageKey, objectKey: string, bundle: Uint8Array<ArrayBuffer>) =>
  encryptObject(key, objectKey, BUNDLE_CONTENT_TYPE, bundle);

/** Throws StorageCryptoError when the bundle was locked with another key or changed. */
export const openBundle = (key: StorageKey, objectKey: string, stored: Uint8Array) =>
  decryptObject(key, objectKey, BUNDLE_CONTENT_TYPE, new Uint8Array(stored));
