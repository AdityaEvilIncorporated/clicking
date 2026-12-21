import { describe, expect, it } from 'vitest';
import {
  ClinicDbCryptoError,
  decryptIntegrationSecrets,
  decryptPatientDbUrl,
  deriveIntegrationsKey,
  encryptIntegrationSecrets,
  encryptPatientDbUrl,
  importClinicDbKeys,
  maskSecretValue,
  signMirrorPayload,
} from './crypto';
import { DEV_CLINIC_DB_ENCRYPTION_KEY } from './dev';
import { mirrorIsStale } from './mirror';

/* AES-256-GCM for clinics.patient_db_url_enc and the mirror signing key (T-018). No DB needed. */

const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000b1';
const URL_ = 'postgres://clinic_app:synthetic_pw@db.example.test:5432/patients?sslmode=require';
const keyB64 = (byte: number) => Buffer.alloc(32, byte).toString('base64');

describe('importClinicDbKeys: key length is validated', () => {
  it('accepts exactly 32 bytes of standard base64', async () => {
    await expect(importClinicDbKeys(DEV_CLINIC_DB_ENCRYPTION_KEY)).resolves.toBeDefined();
  });
  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['16 bytes', Buffer.alloc(16, 1).toString('base64')],
    ['31 bytes', Buffer.alloc(31, 1).toString('base64')],
    ['33 bytes', Buffer.alloc(33, 1).toString('base64')],
    ['hex instead of base64', Buffer.alloc(32, 1).toString('hex')],
    ['base64url alphabet', '-_' + keyB64(1).slice(2)],
  ])('rejects %s', async (_label, k) => {
    await expect(importClinicDbKeys(k)).rejects.toBeInstanceOf(ClinicDbCryptoError);
  });
});

describe('encryptPatientDbUrl / decryptPatientDbUrl', () => {
  it('round-trips, with a fresh random IV every time and no plaintext in the output', async () => {
    const keys = await importClinicDbKeys(keyB64(1));
    const a = await encryptPatientDbUrl(keys, CLINIC, URL_);
    const b = await encryptPatientDbUrl(keys, CLINIC, URL_);
    expect(a).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(b);
    expect(a.slice(0, 19)).not.toBe(b.slice(0, 19)); // IVs differ
    for (const part of ['postgres', 'clinic_app', 'synthetic_pw', 'example'])
      expect(a).not.toContain(part);
    expect(await decryptPatientDbUrl(keys, CLINIC, a)).toBe(URL_);
  });

  it('rejects a wrong key', async () => {
    const enc = await encryptPatientDbUrl(await importClinicDbKeys(keyB64(1)), CLINIC, URL_);
    await expect(
      decryptPatientDbUrl(await importClinicDbKeys(keyB64(2)), CLINIC, enc),
    ).rejects.toThrow(/failed authentication/);
  });

  it('rejects any tampering: ciphertext, tag, IV, truncation, format', async () => {
    const keys = await importClinicDbKeys(keyB64(1));
    const enc = await encryptPatientDbUrl(keys, CLINIC, URL_);
    const body = Buffer.from(enc.slice(3), 'base64url');
    const flip = (i: number) => {
      const c = Buffer.from(body);
      c[i] = (c[i] ?? 0) ^ 1;
      return `v1.${c.toString('base64url')}`;
    };
    for (const bad of [
      flip(0),
      flip(12),
      flip(body.length - 1),
      enc.slice(0, -4),
      `v1.${body.subarray(0, 20).toString('base64url')}`,
    ]) {
      await expect(decryptPatientDbUrl(keys, CLINIC, bad)).rejects.toBeInstanceOf(
        ClinicDbCryptoError,
      );
    }
    await expect(decryptPatientDbUrl(keys, CLINIC, `v2.${enc.slice(3)}`)).rejects.toThrow(
      /unknown format/,
    );
  });

  it('is bound to its clinic: the same ciphertext fails for another clinic', async () => {
    const keys = await importClinicDbKeys(keyB64(1));
    const enc = await encryptPatientDbUrl(keys, CLINIC, URL_);
    await expect(decryptPatientDbUrl(keys, OTHER, enc)).rejects.toThrow(/failed authentication/);
  });

  it('refuses to encrypt something that is not a postgres URL', async () => {
    const keys = await importClinicDbKeys(keyB64(1));
    await expect(encryptPatientDbUrl(keys, CLINIC, 'mysql://x')).rejects.toBeInstanceOf(
      ClinicDbCryptoError,
    );
  });

  it('error messages never contain the URL or the key', async () => {
    const keys = await importClinicDbKeys(keyB64(1));
    const enc = await encryptPatientDbUrl(keys, CLINIC, URL_);
    const err = await decryptPatientDbUrl(await importClinicDbKeys(keyB64(2)), CLINIC, enc).catch(
      (e: Error) => e,
    );
    expect(String((err as Error).message)).not.toMatch(/synthetic_pw|postgres:|AQEB/);
  });
});

describe('mirror signing', () => {
  it('is deterministic per key and differs across keys', async () => {
    const k1 = await importClinicDbKeys(keyB64(1));
    const k2 = await importClinicDbKeys(keyB64(2));
    const s1 = await signMirrorPayload(k1, '{"v":1}');
    expect(s1).toMatch(/^[0-9a-f]{64}$/);
    expect(await signMirrorPayload(k1, '{"v":1}')).toBe(s1);
    expect(await signMirrorPayload(k2, '{"v":1}')).not.toBe(s1);
    expect(await signMirrorPayload(k1, '{"v":2}')).not.toBe(s1);
  });

  it('the derived mirror key is not the encryption key', async () => {
    const k = await importClinicDbKeys(keyB64(1));
    expect(Buffer.from(k.mirrorKeyBytes).equals(Buffer.alloc(32, 1))).toBe(false);
    expect(k.mirrorKeyBytes).toHaveLength(32);
  });

  it('mirrorIsStale: missing, older version, or past refresh_after', () => {
    const now = new Date('2026-12-20T10:00:00Z');
    expect(mirrorIsStale(null, 1, now)).toBe(true);
    expect(mirrorIsStale({ version: 1, refreshAfter: null }, 2, now)).toBe(true);
    expect(mirrorIsStale({ version: 2, refreshAfter: null }, 2, now)).toBe(false);
    expect(
      mirrorIsStale({ version: 2, refreshAfter: new Date('2026-12-20T09:59:00Z') }, 2, now),
    ).toBe(true);
    expect(
      mirrorIsStale({ version: 2, refreshAfter: new Date('2026-12-20T10:01:00Z') }, 2, now),
    ).toBe(false);
  });
});

describe('deriveIntegrationsKey / encryptIntegrationSecrets / decryptIntegrationSecrets', () => {
  it('round-trips secrets with fresh IVs and zero plaintext leakage', async () => {
    const key = await deriveIntegrationsKey(keyB64(1));
    const secretVal = 'AIzaSySyntheticTestSecret9876';
    const a = await encryptIntegrationSecrets(key, 'ai', 'gemini_dev', { apiKey: secretVal });
    const b = await encryptIntegrationSecrets(key, 'ai', 'gemini_dev', { apiKey: secretVal });
    expect(a).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain(secretVal);
    expect(await decryptIntegrationSecrets(key, 'ai', 'gemini_dev', a)).toEqual({
      apiKey: secretVal,
    });
  });

  it('rejects wrong key, tampered ciphertext, and moved kind/providerId', async () => {
    const key1 = await deriveIntegrationsKey(keyB64(1));
    const key2 = await deriveIntegrationsKey(keyB64(2));
    const enc = await encryptIntegrationSecrets(key1, 'ai', 'gemini_dev', {
      apiKey: 'secret-value-1234',
    });

    await expect(decryptIntegrationSecrets(key2, 'ai', 'gemini_dev', enc)).rejects.toThrow(
      /failed authentication/,
    );
    await expect(decryptIntegrationSecrets(key1, 'email', 'gemini_dev', enc)).rejects.toThrow(
      /failed authentication/,
    );
    await expect(decryptIntegrationSecrets(key1, 'ai', 'vertex', enc)).rejects.toThrow(
      /failed authentication/,
    );

    const body = Buffer.from(enc.slice(3), 'base64url');
    body[body.length - 1] = (body[body.length - 1] ?? 0) ^ 1;
    await expect(
      decryptIntegrationSecrets(key1, 'ai', 'gemini_dev', `v1.${body.toString('base64url')}`),
    ).rejects.toBeInstanceOf(ClinicDbCryptoError);
  });

  it('masks secrets to last 4 characters only', () => {
    expect(maskSecretValue('AIzaSyTest1234')).toBe('…1234');
    expect(maskSecretValue('abc')).toBe('••••');
  });
});
