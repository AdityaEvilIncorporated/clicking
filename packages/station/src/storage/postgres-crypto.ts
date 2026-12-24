// AES-256-GCM for object bodies in the Postgres storage adapter (T-029, D-031).
// The key is HKDF-SHA256 derived from CLINIC_DB_ENCRYPTION_KEY with context `storage`
// (info `clinic-os/storage/v1`), so it differs from the patient_db_url key, the mirror key and
// the integrations key. WebCrypto only: same code on Node 22 and Cloudflare Workers.
// Errors carry fixed messages: never a key, a body or a storage key.

type CryptoKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

const enc = new TextEncoder();

/** Format version byte at the start of every ciphertext (patient 0010 CHECKs it). */
export const STORAGE_CIPHER_VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** version (1) + IV (12) + GCM tag (16). */
export const STORAGE_CIPHER_OVERHEAD = 1 + IV_BYTES + TAG_BYTES;

export class StorageCryptoError extends Error {
  override readonly name = 'StorageCryptoError';
}

/** A non-extractable AES-256-GCM key for object bodies. */
export interface StorageKey {
  readonly kind: 'clinic-os/storage/v1';
  readonly aes: CryptoKey;
}

function fromBase64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** Base64 in chunks, so a 5 MB body doesn't build one huge argument list. */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export function base64ToBytes(s: string): Uint8Array<ArrayBuffer> {
  return fromBase64(s);
}

/**
 * Derives the storage key from CLINIC_DB_ENCRYPTION_KEY (32 random bytes, standard base64, the
 * same rule as @clinic-os/db importClinicDbKeys). Anything else throws.
 */
export async function deriveStorageKey(base64Key: string | undefined): Promise<StorageKey> {
  if (typeof base64Key !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(base64Key.trim())) {
    throw new StorageCryptoError('CLINIC_DB_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  }
  const raw = fromBase64(base64Key.trim());
  if (raw.length !== 32) {
    throw new StorageCryptoError('CLINIC_DB_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  }
  const hkdf = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
  const aes = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: enc.encode('clinic-os/storage/v1'),
    },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  return { kind: 'clinic-os/storage/v1', aes };
}

/**
 * A random key for one recording (T-136). It is derived from nothing and can't be exported, so it
 * exists only in this process's memory: when the process drops it, what it locked stays locked.
 */
export async function generateStorageKey(): Promise<StorageKey> {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  try {
    const aes = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    return { kind: 'clinic-os/storage/v1', aes };
  } finally {
    raw.fill(0);
  }
}

/**
 * Additional data binds a ciphertext to its storage key (which includes the clinic id) and its
 * content type: a row copied to another key or clinic, or relabelled, fails to decrypt.
 */
const aad = (key: string, contentType: string) =>
  enc.encode(`clinic-os/storage/v1\n${key}\n${contentType}`);

/** version byte | random 12-byte IV | ciphertext | 16-byte tag. */
export async function encryptObject(
  k: StorageKey,
  key: string,
  contentType: string,
  body: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad(key, contentType), tagLength: TAG_BYTES * 8 },
      k.aes,
      body,
    ),
  );
  const out = new Uint8Array(1 + IV_BYTES + ct.length);
  out[0] = STORAGE_CIPHER_VERSION;
  out.set(iv, 1);
  out.set(ct, 1 + IV_BYTES);
  return out;
}

/** Authenticates and decrypts. Throws StorageCryptoError on a wrong key or any tampering. */
export async function decryptObject(
  k: StorageKey,
  key: string,
  contentType: string,
  blob: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  if (blob.length < STORAGE_CIPHER_OVERHEAD || blob[0] !== STORAGE_CIPHER_VERSION) {
    throw new StorageCryptoError('stored object has an unknown format');
  }
  try {
    const pt = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: blob.slice(1, 1 + IV_BYTES),
        additionalData: aad(key, contentType),
        tagLength: TAG_BYTES * 8,
      },
      k.aes,
      blob.slice(1 + IV_BYTES),
    );
    return new Uint8Array(pt);
  } catch {
    throw new StorageCryptoError('stored object failed authentication (wrong key or tampered)');
  }
}
