/*
 * Google OAuth2 access tokens for a service account, with Web Crypto only (RS256 JWT bearer
 * grant, RFC 7523). Runs unchanged on Cloudflare Workers and Node 22. No Google SDK
 * (AGENTS A1.4 vendor-agnostic rule): this file and gcs.ts are the only GCP-aware code.
 */

export interface AccessTokenProvider {
  getToken(): Promise<string>;
}

export interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const GCS_READ_WRITE_SCOPE = 'https://www.googleapis.com/auth/devstorage.read_write';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

/** Parses the service-account JSON (from the GCP_SA_KEY_JSON secret). Never logs it. */
export function parseServiceAccountKey(json: string): ServiceAccountKey {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('service account key is not valid JSON');
  }
  const k = parsed as Partial<ServiceAccountKey> | null;
  if (!k || typeof k.client_email !== 'string' || typeof k.private_key !== 'string') {
    throw new Error('service account key needs client_email and private_key');
  }
  return {
    client_email: k.client_email,
    private_key: k.private_key,
    ...(typeof k.token_uri === 'string' ? { token_uri: k.token_uri } : {}),
  };
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToDer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN [A-Z ]+-----/, '')
    .replace(/-----END [A-Z ]+-----/, '')
    .replace(/\s+/g, '');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export async function signJwtRs256(
  claims: Record<string, unknown>,
  privateKeyPem: string,
): Promise<string> {
  const enc = new TextEncoder();
  const header = base64UrlEncode(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const payload = base64UrlEncode(enc.encode(JSON.stringify(claims)));
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(privateKeyPem),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    enc.encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export interface ServiceAccountTokenOptions {
  scope?: string;
  fetch?: FetchLike;
  /** Seconds since epoch; injectable for tests. */
  now?: () => number;
}

/** Caches the token until a minute before it expires; concurrent callers share one request. */
export function serviceAccountTokenProvider(
  key: ServiceAccountKey,
  options: ServiceAccountTokenOptions = {},
): AccessTokenProvider {
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const scope = options.scope ?? GCS_READ_WRITE_SCOPE;
  const tokenUri = key.token_uri ?? DEFAULT_TOKEN_URI;
  let cached: { token: string; expiresAt: number } | undefined;
  let inflight: Promise<string> | undefined;

  async function fetchToken(): Promise<string> {
    const iat = now();
    const assertion = await signJwtRs256(
      { iss: key.client_email, scope, aud: tokenUri, iat, exp: iat + 3600 },
      key.private_key,
    );
    const res = await doFetch(tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
    });
    if (!res.ok) throw new Error(`GCP token request failed: HTTP ${res.status}`);
    const body = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== 'string') throw new Error('GCP token response had no token');
    const ttl = typeof body.expires_in === 'number' ? body.expires_in : 3600;
    cached = { token: body.access_token, expiresAt: iat + ttl };
    return body.access_token;
  }

  return {
    async getToken() {
      if (cached && cached.expiresAt - 60 > now()) return cached.token;
      inflight ??= fetchToken().finally(() => {
        inflight = undefined;
      });
      return inflight;
    },
  };
}
