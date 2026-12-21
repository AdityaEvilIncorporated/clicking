import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { beforeAll, describe, expect, it } from 'vitest';
import { openChunkBuffer } from '../ui/capture/buffer';

beforeAll(() => {
  (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange;
});

const S = '00000000-0000-4000-8000-00000005e551';
const E = '00000000-0000-4000-8000-0000000e0a01';
const marker = (seq: number) => new TextEncoder().encode(`SYNTHAUDIO-${seq}`.padEnd(64, '.'));
const contains = (hay: ArrayBuffer, needle: string) =>
  new TextDecoder('latin1').decode(new Uint8Array(hay)).includes(needle);

describe('encrypted IndexedDB buffer', () => {
  it('stores only AES-GCM ciphertext under a non-extractable per-session key', async () => {
    const indexedDB = new IDBFactory();
    const b = await openChunkBuffer({ indexedDB });
    const s = await b.createSession({ sessionId: S, encounterId: E, now: 1 });
    expect(s.key?.extractable).toBe(false);
    expect(s.key?.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
    await expect(crypto.subtle.exportKey('raw', s.key as CryptoKey)).rejects.toThrow();
    await b.putChunk(S, 0, marker(0), 2);
    const [raw] = await b.rawChunks(S);
    expect(raw && contains(raw.data, 'SYNTHAUDIO')).toBe(false);
    expect(await b.readChunk(S, 0)).toEqual(marker(0));
  });

  it('resumes after a reload (new connection), in seq order', async () => {
    const indexedDB = new IDBFactory();
    const b1 = await openChunkBuffer({ indexedDB });
    await b1.createSession({ sessionId: S, encounterId: E, now: 1 });
    for (const seq of [2, 0, 1]) await b1.putChunk(S, seq, marker(seq), 2);
    b1.close();
    const b2 = await openChunkBuffer({ indexedDB });
    expect(await b2.pendingSeqs(S)).toEqual([0, 1, 2]);
    expect(await b2.readChunk(S, 1)).toEqual(marker(1));
    expect((await b2.listSessions()).map((x) => x.sessionId)).toEqual([S]);
  });

  it('binds each chunk to its session and position (no swapping ciphertexts)', async () => {
    const indexedDB = new IDBFactory();
    const b = await openChunkBuffer({ indexedDB });
    await b.createSession({ sessionId: S, encounterId: E, now: 1 });
    await b.putChunk(S, 0, marker(0), 2);
    await b.putChunk(S, 1, marker(1), 2);
    const rows = await b.rawChunks(S);
    // Re-insert chunk 0's ciphertext as seq 1 through a raw transaction.
    const db = await new Promise<IDBDatabase>((r) => {
      const o = indexedDB.open('clinic-os-ambient-scribe');
      o.onsuccess = () => r(o.result);
    });
    const tx = db.transaction('chunks', 'readwrite');
    const store = tx.objectStore('chunks');
    const row0 = await new Promise<{ iv: Uint8Array; data: ArrayBuffer }>((r) => {
      const q = store.get([S, 0]);
      q.onsuccess = () => r(q.result as { iv: Uint8Array; data: ArrayBuffer });
    });
    store.put({ sessionId: S, seq: 1, iv: row0.iv, data: row0.data, createdAt: 3 });
    await new Promise((r) => (tx.oncomplete = r));
    expect(rows).toHaveLength(2);
    await expect(b.readChunk(S, 1)).rejects.toThrow();
  });

  it('clearing a session deletes its chunks and key; a tombstone keeps no key', async () => {
    const indexedDB = new IDBFactory();
    const b = await openChunkBuffer({ indexedDB });
    await b.createSession({ sessionId: S, encounterId: E, now: 1 });
    await b.putChunk(S, 0, marker(0), 2);
    await b.clearSession(S, { keepTombstone: true, now: 9 });
    expect(await b.pendingSeqs(S)).toEqual([]);
    expect(await b.getSession(S)).toMatchObject({ key: null, status: 'discarded', finishedAt: 9 });
    await expect(b.putChunk(S, 1, marker(1), 2)).rejects.toThrow();
    await b.clearSession(S);
    expect(await b.getSession(S)).toBeNull();
  });
});
