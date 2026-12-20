import { describe, expect, it } from 'vitest';
import { AiError } from '../ai/errors';
import { fakeFetch } from '../ai/test-helpers';
import {
  BLOCKED_AI_HOSTS,
  INDIA_ALLOWED_HOSTS,
  assertEgressAllowed,
  createEgressFetch,
  egressAllowHostsFromEnv,
} from '.';

const prod = { mode: 'vertex_mumbai' as const };

describe('egress allowlist: AI_MODE=vertex_mumbai', () => {
  it.each(BLOCKED_AI_HOSTS)('blocks %s', async (host) => {
    const f = fakeFetch(() => new Response('ok'));
    const guarded = createEgressFetch(prod, f.fetch);
    await expect(guarded(`https://${host}/v1/anything?key=secret-test`)).rejects.toThrow(AiError);
    expect(f.calls).toHaveLength(0);
  });

  it.each(BLOCKED_AI_HOSTS)('blocks %s even when added to allowHosts', (host) => {
    expect(() => assertEgressAllowed(`https://${host}/`, { ...prod, allowHosts: [host] })).toThrow(
      /non-India/,
    );
  });

  it.each([
    'https://us-central1-aiplatform.googleapis.com/v1/x',
    'https://aiplatform.googleapis.com/v1/x',
    'https://europe-west4-aiplatform.googleapis.com/v1/x',
    'https://bedrock-runtime.us-east-1.amazonaws.com/model/x/invoke',
    'https://eastus.api.cognitive.microsoft.com/openai',
    'https://eu.api.openai.com/v1',
    'https://API.OPENAI.COM./v1',
    'https://example.com/',
    'https://203.0.113.7/',
  ])('blocks %s', (url) => {
    expect(() => assertEgressAllowed(url, prod)).toThrow(AiError);
  });

  it.each(INDIA_ALLOWED_HOSTS)('allows %s', async (host) => {
    const f = fakeFetch(() => new Response('ok'));
    const res = await createEgressFetch(prod, f.fetch)(`https://${host}/path`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(f.calls[0]?.init?.redirect).toBe('manual');
    expect(f.calls[0]?.init?.method).toBe('POST');
  });

  it('requires HTTPS', () => {
    expect(() =>
      assertEgressAllowed('http://asia-south1-aiplatform.googleapis.com/', prod),
    ).toThrow(/HTTPS/);
  });

  it('accepts Request and URL inputs', () => {
    expect(() => assertEgressAllowed(new Request('https://api.anthropic.com/v1'), prod)).toThrow(
      AiError,
    );
    expect(() =>
      assertEgressAllowed(new URL('https://storage.googleapis.com/b'), prod),
    ).not.toThrow();
  });

  it('allows hosts derived from env (Upstash, declared-centralindia Azure)', () => {
    const allowHosts = egressAllowHostsFromEnv({
      UPSTASH_REDIS_REST_URL: 'https://example-mumbai.upstash.io',
      AZURE_OPENAI_ENDPOINT: 'https://cos-india.openai.azure.com',
      AZURE_OPENAI_REGION: 'centralindia',
    });
    expect(allowHosts).toEqual(['example-mumbai.upstash.io', 'cos-india.openai.azure.com']);
    expect(() =>
      assertEgressAllowed('https://example-mumbai.upstash.io/get/x', { ...prod, allowHosts }),
    ).not.toThrow();
    expect(() =>
      assertEgressAllowed('https://other.openai.azure.com/', { ...prod, allowHosts }),
    ).toThrow();
  });

  it('does not add an Azure host whose region is not declared centralindia', () => {
    expect(
      egressAllowHostsFromEnv({
        AZURE_OPENAI_ENDPOINT: 'https://x.openai.azure.com',
        AZURE_OPENAI_REGION: 'eastus',
      }),
    ).toEqual([]);
  });

  it('refusals name the host only, never the path or query', () => {
    try {
      assertEgressAllowed('https://api.openai.com/v1/projects/p-123?key=secret-test', prod);
      expect.unreachable();
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).toContain('api.openai.com');
      expect(msg).not.toContain('secret-test');
      expect(msg).not.toContain('p-123');
    }
  });
});

describe('egress: AI_MODE=dev_synthetic', () => {
  const dev = { mode: 'dev_synthetic' as const };
  it('allows the Gemini dev endpoint and ordinary hosts', () => {
    expect(() =>
      assertEgressAllowed('https://generativelanguage.googleapis.com/v1beta/x', dev),
    ).not.toThrow();
    expect(() => assertEgressAllowed('http://127.0.0.1:8079/', dev)).not.toThrow();
  });
  it.each(['api.openai.com', 'api.anthropic.com', 'api.elevenlabs.io'])('blocks %s', (host) => {
    expect(() => assertEgressAllowed(`https://${host}/`, dev)).toThrow(AiError);
  });
});

describe('egress: AI_MODE=mock', () => {
  const mock = { mode: 'mock' as const };
  it.each([
    'https://asia-south1-aiplatform.googleapis.com/',
    'https://generativelanguage.googleapis.com/',
    'https://bedrock-runtime.ap-south-1.amazonaws.com/',
    'https://centralindia.api.cognitive.microsoft.com/',
    'https://x.openai.azure.com/',
    'https://api.openai.com/',
  ])('blocks AI host %s', (url) => {
    expect(() => assertEgressAllowed(url, mock)).toThrow(/AI_MODE=mock/);
  });
  it('lets non-AI hosts through and keeps redirects default', async () => {
    const f = fakeFetch(() => new Response('ok'));
    await createEgressFetch(mock, f.fetch)('http://127.0.0.1:8079/ping');
    expect(f.calls[0]?.init).toBeUndefined();
  });
});
