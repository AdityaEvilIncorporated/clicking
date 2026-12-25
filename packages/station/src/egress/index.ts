import type { AiMode, GoogleClinicMode } from '../ai/mode';
import { AiError } from '../ai/errors';
import type { FetchLike } from '../ai/types';

/*
 * Egress guard for Workers (D-027, T-019). Wrap every outbound fetch with createEgressFetch.
 *
 * vertex_mumbai  strict allowlist: India AI endpoints + Google auth/storage + hosts the app
 *                adds (Upstash, a declared-centralindia Azure resource). HTTPS only.
 *                Redirects are not followed. Non-India AI hosts are refused even if added.
 * vertex_global  T-095, one or two consenting clinics: exactly one Google address (the model that was
 *                tested, in our own project) and Google's sign-in address. Nothing can be added.
 * dev_synthetic  the four non-India AI hosts stay blocked except the Gemini dev endpoint.
 * mock           every AI host is blocked (no AI calls in mock); other hosts pass (local dev, CI).
 *
 * Refusals name the host only: paths and query strings can carry ids or keys.
 */

/** Non-India AI hosts named in D-027. Blocked in production, including subdomains. */
export const BLOCKED_AI_HOSTS = [
  'api.openai.com',
  'api.anthropic.com',
  'api.elevenlabs.io',
  'generativelanguage.googleapis.com',
] as const;

/** India-resident (or auth/storage control) hosts allowed under vertex_mumbai. */
export const INDIA_ALLOWED_HOSTS = [
  'asia-south1-aiplatform.googleapis.com',
  'bedrock-runtime.ap-south-1.amazonaws.com',
  'bedrock-runtime.ap-south-2.amazonaws.com',
  'centralindia.api.cognitive.microsoft.com',
  // Service-account token exchange (no PHI; returns an access token).
  'oauth2.googleapis.com',
  // GCS JSON API; the storage adapter refuses buckets outside ASIA-SOUTH1 (T-015).
  'storage.googleapis.com',
] as const;

const DEV_GEMINI_HOST = 'generativelanguage.googleapis.com';

function normaliseHost(host: string): string {
  return host.toLowerCase().replace(/\.$/, '');
}

const isOrSub = (host: string, base: string): boolean => host === base || host.endsWith(`.${base}`);

/** Any AI endpoint, India or not (used to block AI calls in mock mode). */
function isAiHost(host: string): boolean {
  return (
    BLOCKED_AI_HOSTS.some((b) => isOrSub(host, b)) ||
    isOrSub(host, 'aiplatform.googleapis.com') ||
    host.endsWith('-aiplatform.googleapis.com') ||
    /^bedrock(-runtime)?(-fips)?\.[a-z0-9-]+\.amazonaws\.com$/.test(host) ||
    host.endsWith('.openai.azure.com') ||
    host.endsWith('.cognitiveservices.azure.com') ||
    host.endsWith('.api.cognitive.microsoft.com')
  );
}

/** AI endpoints that are outside India. Never allowed in vertex_mumbai, whatever was added. */
function isNonIndiaAiHost(host: string): boolean {
  if (BLOCKED_AI_HOSTS.some((b) => isOrSub(host, b))) return true;
  if (host === 'aiplatform.googleapis.com') return true;
  if (host.endsWith('-aiplatform.googleapis.com'))
    return host !== 'asia-south1-aiplatform.googleapis.com';
  const bedrock = /^bedrock(?:-runtime)?(?:-fips)?\.([a-z0-9-]+)\.amazonaws\.com$/.exec(host);
  if (bedrock) return bedrock[1] !== 'ap-south-1' && bedrock[1] !== 'ap-south-2';
  if (host.endsWith('.api.cognitive.microsoft.com')) {
    return host !== 'centralindia.api.cognitive.microsoft.com';
  }
  return false;
}

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

export interface EgressPolicy {
  mode: AiMode | GoogleClinicMode;
  /** Extra exact hosts allowed under vertex_mumbai (e.g. the Upstash REST host). */
  allowHosts?: readonly string[];
  /** The one address sound may go to under vertex_global. */
  googleUrl?: string;
}

function urlOf(input: string | URL | Request): URL {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  try {
    return new URL(raw);
  } catch {
    throw new AiError('egress', 'egress: invalid URL');
  }
}

/** Throws AiError('egress') when the policy refuses the URL. */
export function assertEgressAllowed(input: string | URL | Request, policy: EgressPolicy): void {
  const url = urlOf(input);
  const host = normaliseHost(url.hostname);
  switch (policy.mode) {
    case 'mock':
      if (isAiHost(host))
        throw new AiError('egress', `egress: AI host ${host} blocked (AI_MODE=mock)`);
      return;
    case 'dev_synthetic':
      if (host !== DEV_GEMINI_HOST && BLOCKED_AI_HOSTS.some((b) => isOrSub(host, b))) {
        throw new AiError('egress', `egress: non-India AI host ${host} blocked`);
      }
      return;
    case 'vertex_global':
      // The whole address, not only the host: another model or project is refused too.
      if (url.href === GOOGLE_TOKEN_URL) return;
      if (policy.googleUrl !== undefined && url.href === policy.googleUrl) return;
      throw new AiError('egress', `egress: ${host} is not the address approved for this clinic`);
    case 'vertex_mumbai': {
      if (url.protocol !== 'https:')
        throw new AiError('egress', `egress: HTTPS required for ${host}`);
      if (isNonIndiaAiHost(host))
        throw new AiError('egress', `egress: non-India AI host ${host} blocked`);
      const extra = (policy.allowHosts ?? []).map(normaliseHost);
      if ((INDIA_ALLOWED_HOSTS as readonly string[]).includes(host) || extra.includes(host)) return;
      throw new AiError('egress', `egress: host ${host} is not on the production allowlist`);
    }
  }
}

/**
 * A fetch that checks every request against the policy. On the paths real sound takes, redirects are
 * not followed (a redirect could leave the allowlist); the 3xx comes back to the caller.
 */
export function createEgressFetch(policy: EgressPolicy, baseFetch?: FetchLike): FetchLike {
  // Call through globalThis at request time: an unbound stored `fetch` throws
  // "Illegal invocation" on Workers.
  const doFetch: FetchLike = baseFetch ?? ((input, init) => globalThis.fetch(input, init));
  return async (input, init) => {
    assertEgressAllowed(input, policy);
    if (policy.mode === 'vertex_mumbai' || policy.mode === 'vertex_global') {
      return doFetch(input, { ...init, redirect: 'manual' });
    }
    return doFetch(input, init);
  };
}

/** Hosts to add from config: the Upstash REST host, and an Azure resource declared centralindia. */
export function egressAllowHostsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const hosts: string[] = [];
  const add = (raw: string | undefined): void => {
    if (!raw) return;
    try {
      hosts.push(normaliseHost(new URL(raw).hostname));
    } catch {
      // ignored: invalid URLs are reported by the code that uses them
    }
  };
  add(env.UPSTASH_REDIS_REST_URL);
  if ((env.AZURE_OPENAI_REGION ?? '').trim().toLowerCase() === 'centralindia')
    add(env.AZURE_OPENAI_ENDPOINT);
  return hosts;
}
