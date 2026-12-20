import { describe, expect, it } from 'vitest';
import {
  createPostgresAudioSweeper,
  createPostgresStorage,
  isTransientKey,
  deriveStorageKey,
  PostgresStorageError,
  StorageCryptoError,
  StorageKeyError,
  StorageLimitError,
} from './index';
import {
  base64ToBytes,
  bytesToBase64,
  decryptObject,
  encryptObject,
  STORAGE_CIPHER_OVERHEAD,
} from './postgres-crypto';

// Unit tests without a database. The full ObjectStorage contract, RLS and the real DELETE run
// against Postgres in postgres.db.test.ts (`pnpm test:db`).

/** Synthetic test keys (not secrets): 32 bytes, base64. */
const KEY_A = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const KEY_B = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
const CLINIC_ID = '00000000-0000-4000-8000-0000000000aa';
const P = `clinics/${CLINIC_ID}`;
const bytes = (...b: number[]) => new Uint8Array(b);

describe('storage encryption (AES-256-GCM, HKDF context `storage`)', () => {
  it('round-trips and adds exactly the fixed overhead', async () => {
    const k = await deriveStorageKey(KEY_A);
    const blob = await encryptObject(k, `${P}/rx/1.pdf`, 'application/pdf', bytes(1, 2, 3));
    expect(blob.length).toBe(3 + STORAGE_CIPHER_OVERHEAD);
    expect(blob[0]).toBe(1);
    const pt = await decryptObject(k, `${P}/rx/1.pdf`, 'application/pdf', blob);
    expect([...pt]).toEqual([1, 2, 3]);
  });

  it('uses a fresh IV each time (same input, different ciphertext)', async () => {
    const k = await deriveStorageKey(KEY_A);
    const a = await encryptObject(k, `${P}/x`, 'a/b', bytes(5, 5, 5));
    const b = await encryptObject(k, `${P}/x`, 'a/b', bytes(5, 5, 5));
    expect(bytesToBase64(a)).not.toBe(bytesToBase64(b));
  });

  it('fails with a wrong key, a moved row, a relabelled content type or a flipped bit', async () => {
    const k = await deriveStorageKey(KEY_A);
    const other = await deriveStorageKey(KEY_B);
    const blob = await encryptObject(k, `${P}/rx/1.pdf`, 'application/pdf', bytes(1, 2, 3));
    const flipped = blob.slice();
    flipped[20] = (flipped[20] ?? 0) ^ 1;
    const otherClinic = 'clinics/00000000-0000-4000-8000-0000000000bb/rx/1.pdf';
    for (const attempt of [
      () => decryptObject(other, `${P}/rx/1.pdf`, 'application/pdf', blob),
      () => decryptObject(k, otherClinic, 'application/pdf', blob),
      () => decryptObject(k, `${P}/rx/1.pdf`, 'text/html', blob),
      () => decryptObject(k, `${P}/rx/1.pdf`, 'application/pdf', flipped),
      () => decryptObject(k, `${P}/rx/1.pdf`, 'application/pdf', blob.slice(0, 10)),
    ]) {
      await expect(attempt()).rejects.toBeInstanceOf(StorageCryptoError);
    }
  });

  it('refuses a malformed CLINIC_DB_ENCRYPTION_KEY', async () => {
    for (const bad of [undefined, '', 'abc', 'a'.repeat(64), KEY_A.slice(0, 40) + '===']) {
      await expect(deriveStorageKey(bad)).rejects.toBeInstanceOf(StorageCryptoError);
    }
  });

  it('base64 helpers handle bodies larger than one chunk', () => {
    const big = new Uint8Array(200_000).map((_, i) => i % 251);
    expect(base64ToBytes(bytesToBase64(big))).toEqual(big);
  });
});

describe('isTransientKey (raw audio: never backed up)', () => {
  it('matches T-020 scribe-audio keys and clinics/<id>/audio/, nothing else', () => {
    expect(isTransientKey(`scribe-audio/${CLINIC_ID}/s/a-0000000000001.bin`)).toBe(true);
    expect(isTransientKey(`${P}/audio/a.webm`)).toBe(true);
    expect(isTransientKey(`${P}/rx/a.pdf`)).toBe(false);
    expect(isTransientKey(`${P}/audiobook/a`)).toBe(false);
    expect(isTransientKey(`rx/${CLINIC_ID}/audio/a`)).toBe(false);
  });
});

describe('createPostgresAudioSweeper: checks before any I/O', () => {
  const noIo = <T>(): Promise<T> => Promise.reject(new Error('run() must not be called'));
  const sw = createPostgresAudioSweeper({ run: noIo, encryptionKey: KEY_A });
  it('handles raw-audio keys only, never reads bodies, and only writes small markers', async () => {
    await expect(sw.delete(`${P}/rx/1.pdf`)).rejects.toBeInstanceOf(StorageKeyError);
    await expect(sw.put('scribe-audio/not-a-uuid/s/m', '')).rejects.toBeInstanceOf(StorageKeyError);
    await expect(sw.get(`scribe-audio/${CLINIC_ID}/s/a.bin`)).rejects.toBeInstanceOf(
      PostgresStorageError,
    );
    await expect(
      sw.put(`scribe-audio/${CLINIC_ID}/s/a.bin`, new Uint8Array(2048)),
    ).rejects.toBeInstanceOf(StorageLimitError);
    for (const wide of ['', 'clinics/', `${P}/`, `${P}/rx/`]) {
      await expect(sw.list(wide)).rejects.toBeInstanceOf(StorageKeyError);
    }
  });
});

describe('createPostgresStorage: checks before any I/O', () => {
  const noIo = <T>(): Promise<T> => Promise.reject(new Error('run() must not be called'));
  const make = (extra: { maxObjectBytes?: number } = {}) =>
    createPostgresStorage({ clinicId: CLINIC_ID, run: noIo, encryptionKey: KEY_A, ...extra });

  it('rejects keys outside its clinic, and the bare clinic prefix', async () => {
    const s = make();
    for (const bad of [
      'clinics/00000000-0000-4000-8000-0000000000bb/rx/1.pdf',
      'scribe-audio/00000000-0000-4000-8000-0000000000bb/s/a.bin',
      `scribe-audio/${CLINIC_ID.toUpperCase()}/s/a.bin`,
      'rx/1.pdf',
      `${P}`,
      `${P}/`,
    ]) {
      await expect(s.put(bad, 'x')).rejects.toBeInstanceOf(StorageKeyError);
      await expect(s.get(bad)).rejects.toBeInstanceOf(StorageKeyError);
      await expect(s.delete(bad)).rejects.toBeInstanceOf(StorageKeyError);
    }
  });

  it('enforces the per-object cap (default 5 MB)', async () => {
    const s = make();
    const err = await s
      .put(`${P}/rx/big.pdf`, new Uint8Array(5 * 1024 * 1024 + 1))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageLimitError);
    expect((err as StorageLimitError).code).toBe('object_too_large');
  });

  it('scribe-audio/ gets its own 16 MB cap (a 60-min session bundle), longest prefix wins', async () => {
    const audio = `scribe-audio/${CLINIC_ID}/00000000-0000-4000-8000-0000000000cc/a.bin`;
    const err = await make()
      .put(audio, new Uint8Array(16 * 1024 * 1024 + 1))
      .catch((e: unknown) => e);
    expect((err as StorageLimitError).code).toBe('object_too_large');
    // Under the cap it gets past the size check and reaches the DB (run() refuses here).
    await expect(make().put(audio, new Uint8Array(11 * 1024 * 1024))).rejects.toThrow(
      PostgresStorageError,
    );
    const custom = createPostgresStorage({
      clinicId: CLINIC_ID,
      run: noIo,
      encryptionKey: KEY_A,
      prefixMaxObjectBytes: { 'scribe-audio/': 10, [`scribe-audio/${CLINIC_ID}/`]: 20 },
    });
    await expect(custom.put(audio, new Uint8Array(15))).rejects.toThrow(PostgresStorageError);
    expect(() =>
      createPostgresStorage({
        clinicId: CLINIC_ID,
        run: noIo,
        encryptionKey: KEY_A,
        prefixMaxObjectBytes: { 'scribe-audio/': 26 * 1024 * 1024 },
      }),
    ).toThrow(RangeError);
  });

  it('refuses caps above the DB ceiling and odd content types', async () => {
    expect(() => make({ maxObjectBytes: 26 * 1024 * 1024 })).toThrow(RangeError);
    expect(() =>
      createPostgresStorage({ clinicId: 'nope', run: noIo, encryptionKey: KEY_A }),
    ).toThrow(TypeError);
    await expect(make().put(`${P}/rx/a`, 'x', { contentType: 'a\nb' })).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  it('turns driver errors into a fixed message: no key, no parameters, no cause', async () => {
    const leaky = Object.assign(
      new Error(`Failed query: INSERT … params: ${P}/rx/secret-name.pdf,SYNTHETIC-PAYLOAD`),
      { cause: Object.assign(new Error('new row violates row-level security'), { code: '42501' }) },
    );
    const s = createPostgresStorage({
      clinicId: CLINIC_ID,
      run: () => Promise.reject(leaky),
      encryptionKey: KEY_A,
    });
    const err = await s
      .put(`${P}/rx/secret-name.pdf`, 'SYNTHETIC-PAYLOAD')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PostgresStorageError);
    expect((err as PostgresStorageError).sqlState).toBe('42501');
    const text = `${String((err as Error).message)} ${JSON.stringify(err)}`;
    expect(text).not.toContain('secret-name');
    expect(text).not.toContain('SYNTHETIC');
    expect((err as Error).cause).toBeUndefined();
  });
});
