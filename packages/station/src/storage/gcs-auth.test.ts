import { describe, expect, it } from 'vitest';
import { createFakeGcs } from './fake-gcs';
import { createGcsStorageFromEnv } from './gcs';
import {
  base64UrlEncode,
  parseServiceAccountKey,
  serviceAccountTokenProvider,
  type FetchLike,
} from './gcs-auth';

// Throwaway RSA key generated per run: no real credentials anywhere in the repo.
async function makeKey(): Promise<{ pem: string; publicKey: CryptoKey }> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const der = new Uint8Array(
    (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer,
  );
  let bin = '';
  for (const b of der) bin += String.fromCharCode(b);
  const body = btoa(bin).replace(/(.{64})/g, '$1\n');
  return {
    pem: `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`,
    publicKey: pair.publicKey,
  };
}

function b64urlDecode(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const TOKEN_URI = 'https://oauth2.googleapis.com/token';

function tokenEndpoint(publicKey: CryptoKey, calls: { assertion: string }[]): FetchLike {
  return async (input, init) => {
    expect(input).toBe(TOKEN_URI);
    const form = new URLSearchParams(String(init?.body));
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const assertion = form.get('assertion') ?? '';
    const [h = '', p = '', s = ''] = assertion.split('.');
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      b64urlDecode(s),
      new TextEncoder().encode(`${h}.${p}`),
    );
    if (!ok) return new Response('{}', { status: 400 });
    calls.push({ assertion });
    return Response.json({ access_token: `tok-${calls.length}`, expires_in: 3600 });
  };
}

describe('service-account tokens (Web Crypto RS256)', () => {
  it('signs a verifiable JWT with the right claims and caches the token', async () => {
    const { pem, publicKey } = await makeKey();
    const calls: { assertion: string }[] = [];
    let t = 1_000_000;
    const tokens = serviceAccountTokenProvider(
      { client_email: 'svc@test-project.iam.gserviceaccount.com', private_key: pem },
      { fetch: tokenEndpoint(publicKey, calls), now: () => t },
    );
    const [a, b] = await Promise.all([tokens.getToken(), tokens.getToken()]);
    expect(a).toBe('tok-1');
    expect(b).toBe('tok-1');
    expect(calls).toHaveLength(1);
    const [header = '', payload = ''] = calls[0]?.assertion.split('.') ?? [];
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(header)))).toEqual({
      alg: 'RS256',
      typ: 'JWT',
    });
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(payload)))).toEqual({
      iss: 'svc@test-project.iam.gserviceaccount.com',
      scope: 'https://www.googleapis.com/auth/devstorage.read_write',
      aud: TOKEN_URI,
      iat: 1_000_000,
      exp: 1_003_600,
    });
    t += 3600 - 30; // inside the 60 s refresh margin
    expect(await tokens.getToken()).toBe('tok-2');
  });

  it('fails clearly on a bad token response, without leaking the key', async () => {
    const { pem } = await makeKey();
    const tokens = serviceAccountTokenProvider(
      { client_email: 'svc@test-project.iam.gserviceaccount.com', private_key: pem },
      { fetch: () => Promise.resolve(new Response('{"error":"invalid_grant"}', { status: 400 })) },
    );
    const err = (await tokens.getToken().catch((e: unknown) => e)) as Error;
    expect(err.message).toBe('GCP token request failed: HTTP 400');
  });

  it('parseServiceAccountKey validates shape and never echoes input', () => {
    expect(() => parseServiceAccountKey('not json secret-ish')).toThrow(
      'service account key is not valid JSON',
    );
    expect(() => parseServiceAccountKey('{"client_email":"x"}')).toThrow(
      /needs client_email and private_key/,
    );
  });

  it('base64url has no padding or +/', () => {
    expect(base64UrlEncode(new Uint8Array([251, 255, 191]))).toBe('-_-_');
  });

  it('createGcsStorageFromEnv wires token + storage end to end', async () => {
    const { pem, publicKey } = await makeKey();
    const calls: { assertion: string }[] = [];
    const gcs = createFakeGcs('clinic-files', 'tok-1');
    const tokenFetch = tokenEndpoint(publicKey, calls);
    const routed: FetchLike = (input, init) =>
      input === TOKEN_URI ? tokenFetch(input, init) : gcs.fetch(input, init);
    const s = createGcsStorageFromEnv(
      {
        GCS_BUCKET: 'clinic-files',
        GCP_SA_KEY_JSON: JSON.stringify({
          client_email: 'svc@test-project.iam.gserviceaccount.com',
          private_key: pem,
        }),
      },
      routed,
    );
    await s.put('clinics/00000000-0000-4000-8000-000000000001/a', 'x');
    expect(gcs.objects.size).toBe(1);
    expect(() => createGcsStorageFromEnv({})).toThrow(/GCP_SA_KEY_JSON and GCS_BUCKET/);
  });
});
