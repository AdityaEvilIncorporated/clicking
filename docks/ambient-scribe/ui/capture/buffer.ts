/*
 * Offline buffer for consultation audio (T-020). Every chunk goes to IndexedDB before upload,
 * encrypted with AES-GCM under a per-session key that is generated non-extractable: the browser
 * can use it, but no script can read its bytes. The CryptoKey object itself is stored with the
 * session (structured clone keeps it non-extractable), so uploads resume after a reload.
 * Clearing a session deletes its chunks and its key (crypto-shredding).
 *
 * Nothing here is ever logged. Stored rows hold ids, sequence numbers and ciphertext only.
 */

export const DB_NAME = 'clinic-os-ambient-scribe';
const DB_VERSION = 1;
const SESSIONS = 'sessions';
const CHUNKS = 'chunks';

export type SessionStatus = 'recording' | 'finished' | 'discarded';

export interface BufferedSession {
  sessionId: string;
  encounterId: string;
  /** Non-extractable AES-GCM key. Absent once the session is discarded (tombstone only). */
  key: CryptoKey | null;
  status: SessionStatus;
  startedAt: number;
  /** Time of Finish (or of Discard). The buffer must be empty ≤ 5 min after it. */
  finishedAt: number | null;
  /** Next chunk sequence number to assign. */
  nextSeq: number;
  /** Seqs the server has confirmed (kept so Finish can list them after a reload). */
  uploadedSeqs: number[];
  /** Recorded milliseconds so far (for the timer after a reload). */
  elapsedMs: number;
  /** Last sign of life (a recorded segment or a keepalive the server took). Absent in old rows. */
  lastActivityAt?: number;
  /**
   * Send time of the last request the server confirmed for this session. Absent while the server
   * holds nothing of it, so there is nothing it could have deleted.
   */
  lastContactAt?: number;
}

interface ChunkRow {
  sessionId: string;
  seq: number;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
  createdAt: number;
}

export interface ChunkBuffer {
  createSession(input: {
    sessionId: string;
    encounterId: string;
    now: number;
  }): Promise<BufferedSession>;
  getSession(sessionId: string): Promise<BufferedSession | null>;
  listSessions(): Promise<BufferedSession[]>;
  updateSession(
    sessionId: string,
    patch: Partial<Omit<BufferedSession, 'sessionId'>>,
  ): Promise<BufferedSession | null>;
  putChunk(sessionId: string, seq: number, bytes: Uint8Array, now: number): Promise<void>;
  readChunk(sessionId: string, seq: number): Promise<Uint8Array<ArrayBuffer> | null>;
  /** Buffered (not yet uploaded) seqs, ascending. */
  pendingSeqs(sessionId: string): Promise<number[]>;
  deleteChunk(sessionId: string, seq: number): Promise<void>;
  /** Deletes the session's chunks and key. `keepTombstone` leaves a keyless discarded row. */
  clearSession(sessionId: string, opts?: { keepTombstone?: boolean; now?: number }): Promise<void>;
  /** Raw stored rows, for tests that prove only ciphertext is at rest. */
  rawChunks(sessionId: string): Promise<{ seq: number; data: ArrayBuffer }[]>;
  close(): void;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(new Error('indexeddb request failed'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(new Error('indexeddb transaction failed'));
    tx.onabort = () => reject(new Error('indexeddb transaction aborted'));
  });
}

export async function openChunkBuffer(
  opts: { indexedDB?: IDBFactory; dbName?: string; crypto?: Crypto } = {},
): Promise<ChunkBuffer> {
  const idb = opts.indexedDB ?? globalThis.indexedDB;
  const subtle = (opts.crypto ?? globalThis.crypto).subtle;
  const cryptoImpl = opts.crypto ?? globalThis.crypto;
  if (!idb) throw new Error('IndexedDB is not available');
  const open = idb.open(opts.dbName ?? DB_NAME, DB_VERSION);
  open.onupgradeneeded = () => {
    const db = open.result;
    if (!db.objectStoreNames.contains(SESSIONS))
      db.createObjectStore(SESSIONS, { keyPath: 'sessionId' });
    if (!db.objectStoreNames.contains(CHUNKS))
      db.createObjectStore(CHUNKS, { keyPath: ['sessionId', 'seq'] });
  };
  const db = await req(open);

  const getSession = async (sessionId: string) =>
    ((await req(db.transaction(SESSIONS).objectStore(SESSIONS).get(sessionId))) as
      BufferedSession | undefined) ?? null;

  const range = (sessionId: string) =>
    IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER]);

  const buffer: ChunkBuffer = {
    async createSession({ sessionId, encounterId, now }) {
      const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      const row: BufferedSession = {
        sessionId,
        encounterId,
        key,
        status: 'recording',
        startedAt: now,
        finishedAt: null,
        nextSeq: 0,
        uploadedSeqs: [],
        elapsedMs: 0,
        lastActivityAt: now,
      };
      const tx = db.transaction(SESSIONS, 'readwrite');
      tx.objectStore(SESSIONS).put(row);
      await done(tx);
      return row;
    },

    getSession,

    async listSessions() {
      return (await req(
        db.transaction(SESSIONS).objectStore(SESSIONS).getAll(),
      )) as BufferedSession[];
    },

    async updateSession(sessionId, patch) {
      const tx = db.transaction(SESSIONS, 'readwrite');
      const store = tx.objectStore(SESSIONS);
      const cur = (await req(store.get(sessionId))) as BufferedSession | undefined;
      if (!cur) {
        await done(tx);
        return null;
      }
      const next = { ...cur, ...patch, sessionId };
      store.put(next);
      await done(tx);
      return next;
    },

    async putChunk(sessionId, seq, bytes, now) {
      const s = await getSession(sessionId);
      if (!s?.key) throw new Error('no key for this session');
      const iv = cryptoImpl.getRandomValues(new Uint8Array(12));
      // The session id and seq are bound as additional data, so a chunk can't be replayed into
      // another session or position.
      const data = await subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`${sessionId}:${seq}`) },
        s.key,
        new Uint8Array(bytes),
      );
      const tx = db.transaction(CHUNKS, 'readwrite');
      const row: ChunkRow = { sessionId, seq, iv, data, createdAt: now };
      tx.objectStore(CHUNKS).put(row);
      await done(tx);
    },

    async readChunk(sessionId, seq) {
      const s = await getSession(sessionId);
      if (!s?.key) return null;
      const row = (await req(db.transaction(CHUNKS).objectStore(CHUNKS).get([sessionId, seq]))) as
        ChunkRow | undefined;
      if (!row) return null;
      const plain = await subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: row.iv,
          additionalData: new TextEncoder().encode(`${sessionId}:${seq}`),
        },
        s.key,
        row.data,
      );
      return new Uint8Array(plain);
    },

    async pendingSeqs(sessionId) {
      const keys = (await req(
        db.transaction(CHUNKS).objectStore(CHUNKS).getAllKeys(range(sessionId)),
      )) as unknown as [string, number][];
      return keys.map((k) => k[1]).sort((a, b) => a - b);
    },

    async deleteChunk(sessionId, seq) {
      const tx = db.transaction(CHUNKS, 'readwrite');
      tx.objectStore(CHUNKS).delete([sessionId, seq]);
      await done(tx);
    },

    async clearSession(sessionId, o = {}) {
      const tx = db.transaction([SESSIONS, CHUNKS], 'readwrite');
      tx.objectStore(CHUNKS).delete(range(sessionId));
      const sessions = tx.objectStore(SESSIONS);
      if (o.keepTombstone) {
        const cur = (await req(sessions.get(sessionId))) as BufferedSession | undefined;
        if (cur) {
          sessions.put({
            ...cur,
            key: null,
            status: 'discarded',
            finishedAt: cur.finishedAt ?? o.now ?? Date.now(),
          } satisfies BufferedSession);
        }
      } else {
        sessions.delete(sessionId);
      }
      await done(tx);
    },

    async rawChunks(sessionId) {
      const rows = (await req(
        db.transaction(CHUNKS).objectStore(CHUNKS).getAll(range(sessionId)),
      )) as ChunkRow[];
      return rows.map((r) => ({ seq: r.seq, data: r.data }));
    },

    close() {
      db.close();
    },
  };
  return buffer;
}
