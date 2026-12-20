// AES-256-GCM for clinics.patient_db_url_enc, and the mirror-signing key (D-024, T-018).
// WebCrypto only (crypto.subtle), so it runs unchanged in Node 22 and Cloudflare Workers.
// Never log a plaintext URL or the key: errors here carry fixed messages only.

// Structural, so it typechecks under @types/node, DOM and @cloudflare/workers-types alike.
type CryptoKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Ciphertext format version prefix: `v1.` + base64url(iv[12] | ciphertext | tag[16]). */
export const PATIENT_DB_URL_PREFIX = 'v1.';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class ClinicDbCryptoError extends Error {
  override readonly name = 'ClinicDbCryptoError';
}

export interface ClinicDbKeys {
  /** AES-256-GCM key for patient_db_url (non-extractable). */
  readonly aes: CryptoKey;
  /** HMAC-SHA256 key that signs mirror snapshots (non-extractable). */
  readonly mirror: CryptoKey;
  /**
   * The raw mirror-verification key, installed in each patient DB (app.mirror_key) by the
   * migration owner. Derived, so the encryption key itself never leaves the app.
   */
  readonly mirrorKeyBytes: Uint8Array;
}

function fromBase64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replaceAll('-', '+').replaceAll('_', '/');
  return fromBase64(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Imports CLINIC_DB_ENCRYPTION_KEY: exactly 32 random bytes, standard base64 (44 characters,
 * e.g. `openssl rand -base64 32`). Anything else throws, so a truncated or hex key can't
 * silently weaken encryption.
 */
export async function importClinicDbKeys(base64Key: string | undefined): Promise<ClinicDbKeys> {
  if (typeof base64Key !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(base64Key.trim())) {
    throw new ClinicDbCryptoError('CLINIC_DB_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  }
  const raw = fromBase64(base64Key.trim());
  if (raw.length !== 32) {
    throw new ClinicDbCryptoError('CLINIC_DB_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  }
  const subtle = crypto.subtle;
  const aes = await subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
  const hkdf = await subtle.importKey('raw', raw, 'HKDF', false, ['deriveBits']);
  const bits = await subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: enc.encode('clinic-os/mirror-hmac/v1'),
    },
    hkdf,
    256,
  );
  const mirrorKeyBytes = new Uint8Array(bits);
  const mirror = await subtle.importKey(
    'raw',
    mirrorKeyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return { aes, mirror, mirrorKeyBytes };
}

/** The ciphertext is bound to its clinic: moving it to another clinic's row fails to decrypt. */
const aad = (clinicId: string) =>
  enc.encode(`clinic-os/patient_db_url/v1/${clinicId.toLowerCase()}`);

/** Encrypts a postgres:// URL for `clinics.patient_db_url_enc`. Random 12-byte IV per value. */
export async function encryptPatientDbUrl(
  keys: ClinicDbKeys,
  clinicId: string,
  url: string,
): Promise<string> {
  if (!/^postgres(?:ql)?:\/\//.test(url)) {
    throw new ClinicDbCryptoError('patient DB URL must start with postgres:// or postgresql://');
  }
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad(clinicId), tagLength: TAG_BYTES * 8 },
      keys.aes,
      enc.encode(url),
    ),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return PATIENT_DB_URL_PREFIX + toBase64Url(out);
}

/** Decrypts and authenticates (GCM tag + clinic-bound AAD). Throws on any tampering or wrong key. */
export async function decryptPatientDbUrl(
  keys: ClinicDbKeys,
  clinicId: string,
  value: string,
): Promise<string> {
  if (!value.startsWith(PATIENT_DB_URL_PREFIX)) {
    throw new ClinicDbCryptoError('patient_db_url_enc has an unknown format');
  }
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64Url(value.slice(PATIENT_DB_URL_PREFIX.length));
  } catch {
    throw new ClinicDbCryptoError('patient_db_url_enc has an unknown format');
  }
  if (bytes.length < IV_BYTES + TAG_BYTES + 1) {
    throw new ClinicDbCryptoError('patient_db_url_enc is too short');
  }
  try {
    const pt = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: bytes.slice(0, IV_BYTES),
        additionalData: aad(clinicId),
        tagLength: TAG_BYTES * 8,
      },
      keys.aes,
      bytes.slice(IV_BYTES),
    );
    return dec.decode(pt);
  } catch {
    throw new ClinicDbCryptoError(
      'patient_db_url_enc failed authentication (wrong key or tampered)',
    );
  }
}

/** HMAC-SHA256 of the exact payload text, hex. Verified in SQL by app.apply_clinic_mirror(). */
export async function signMirrorPayload(keys: ClinicDbKeys, payload: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', keys.mirror, enc.encode(payload));
  return toHex(new Uint8Array(sig));
}

// ───────────── Integrations secrets (T-028, HKDF context "integrations") ─────────────

export const INTEGRATION_SECRET_PREFIX = 'v1.';
export type IntegrationCryptoKey = CryptoKey;

function validateBase64Key32(base64Key: string | undefined): Uint8Array<ArrayBuffer> {
  if (typeof base64Key !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(base64Key.trim())) {
    throw new ClinicDbCryptoError('CLINIC_DB_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  }
  const raw = fromBase64(base64Key.trim());
  if (raw.length !== 32) {
    throw new ClinicDbCryptoError('CLINIC_DB_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  }
  return raw;
}

/**
 * Derives an AES-256-GCM key for `provider_configs.secret_enc` via HKDF-SHA256 with context
 * `integrations` from `CLINIC_DB_ENCRYPTION_KEY` (T-028). Non-extractable.
 */
export async function deriveIntegrationsKey(
  base64Key: string | undefined,
): Promise<IntegrationCryptoKey> {
  const raw = validateBase64Key32(base64Key);
  const hkdf = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: enc.encode('integrations'),
    },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

const integrationAad = (kind: string, providerId: string) =>
  enc.encode(`clinic-os/provider_configs/v1/${kind}/${providerId}`);

/** Encrypts a secret key-value map for `provider_configs.secret_enc`. Random 12-byte IV per save. */
export async function encryptIntegrationSecrets(
  key: IntegrationCryptoKey,
  kind: string,
  providerId: string,
  secrets: Record<string, string>,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const payload = JSON.stringify(secrets);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: integrationAad(kind, providerId),
        tagLength: TAG_BYTES * 8,
      },
      key,
      enc.encode(payload),
    ),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return INTEGRATION_SECRET_PREFIX + toBase64Url(out);
}

/** Decrypts `provider_configs.secret_enc`. Throws fixed error on tampering, wrong key, or moved slot. */
export async function decryptIntegrationSecrets(
  key: IntegrationCryptoKey,
  kind: string,
  providerId: string,
  ciphertext: string,
): Promise<Record<string, string>> {
  if (!ciphertext.startsWith(INTEGRATION_SECRET_PREFIX)) {
    throw new ClinicDbCryptoError('provider_configs secret_enc has an unknown format');
  }
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64Url(ciphertext.slice(INTEGRATION_SECRET_PREFIX.length));
  } catch {
    throw new ClinicDbCryptoError('provider_configs secret_enc has an unknown format');
  }
  if (bytes.length < IV_BYTES + TAG_BYTES + 2) {
    throw new ClinicDbCryptoError('provider_configs secret_enc is too short');
  }
  try {
    const pt = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: bytes.slice(0, IV_BYTES),
        additionalData: integrationAad(kind, providerId),
        tagLength: TAG_BYTES * 8,
      },
      key,
      bytes.slice(IV_BYTES),
    );
    const parsed: unknown = JSON.parse(dec.decode(pt));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('bad shape');
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch {
    throw new ClinicDbCryptoError(
      'provider_configs secret_enc failed authentication (wrong key or tampered)',
    );
  }
}

/** Returns a write-only masked suffix (`…1234`) safe for UI/API display. */
export function maskSecretValue(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 4) return '••••';
  return `…${trimmed.slice(-4)}`;
}
