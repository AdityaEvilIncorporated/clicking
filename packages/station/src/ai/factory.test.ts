import { describe, expect, it } from 'vitest';
import { AiError } from './errors';
import { createScribeProvider } from './factory';
import { MOCK_DRAFT } from './adapters/mock';
import { SYNTH_AUDIO, fakeFetch, geminiText, json } from './test-helpers';

const VERTEX_ENV = {
  AI_MODE: 'vertex_mumbai',
  GCP_PROJECT_ID: 'cos-synthetic-test',
  GCP_LOCATION: 'asia-south1',
  VERTEX_MODEL_ID: 'gemini-3.5-flash-lite',
  GCP_ACCESS_TOKEN: 'test-token',
};

const FALLBACK_ENV = {
  AZURE_OPENAI_ENDPOINT: 'https://centralindia.api.cognitive.microsoft.com',
  AZURE_OPENAI_KEY: 'test-azure-key',
  AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT: 'gpt-4o-transcribe',
  AWS_REGION: 'ap-south-1',
  AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE',
  AWS_SECRET_ACCESS_KEY: 'test-secret',
  BEDROCK_MODEL_ID: 'in.anthropic.claude-sonnet-5',
};

const DEV_ENV = {
  AI_MODE: 'dev_synthetic',
  GEMINI_DEV_SYNTHETIC_API_KEY: 'synthetic-test-key',
  VERTEX_MODEL_ID: 'gemini-3.5-flash-lite',
};

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as AiError).code;
  }
  return 'no-throw';
};

describe('createScribeProvider: AI_MODE=mock', () => {
  it('defaults to the offline mock provider', async () => {
    const p = createScribeProvider({});
    expect(p.id).toBe('mock');
    expect(p.network).toBe(false);
    expect(await p.extract(await p.transcribe(SYNTH_AUDIO, 'audio/webm'))).toEqual(MOCK_DRAFT);
  });

  it.each(['vertex', 'gemini_dev', 'azure_bedrock'] as const)('refuses %s', (provider) => {
    expect(() => createScribeProvider({ ...VERTEX_ENV, AI_MODE: 'mock' }, { provider })).toThrow(
      /not allowed when AI_MODE=mock/,
    );
  });
});

describe('createScribeProvider: AI_MODE=dev_synthetic', () => {
  it('defaults to the Gemini dev provider and calls the dev endpoint with the key in a header', async () => {
    const f = fakeFetch(() => geminiText(JSON.stringify(MOCK_DRAFT)));
    const p = createScribeProvider(DEV_ENV, { fetch: f.fetch });
    expect(p.id).toBe('gemini_dev:gemini-3.5-flash-lite');
    await p.extract({ text: 'DOCTOR: synthetic line' });
    expect(f.calls[0]?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    expect(f.calls[0]?.url).not.toContain('synthetic-test-key');
    expect((f.calls[0]?.init?.headers as Record<string, string>)['x-goog-api-key']).toBe(
      'synthetic-test-key',
    );
  });

  it('throws when the dev key is missing', () => {
    expect(() => createScribeProvider({ ...DEV_ENV, GEMINI_DEV_SYNTHETIC_API_KEY: '' })).toThrow(
      /GEMINI_DEV_SYNTHETIC_API_KEY is not set/,
    );
  });

  it('also allows vertex, azure_bedrock and mock for synthetic runs', () => {
    const env = { ...DEV_ENV, ...VERTEX_ENV, ...FALLBACK_ENV, AI_MODE: 'dev_synthetic' };
    expect(createScribeProvider(env, { provider: 'vertex' }).id).toBe(
      'vertex:gemini-3.5-flash-lite',
    );
    expect(createScribeProvider(env, { provider: 'azure_bedrock' }).id).toContain('bedrock:');
    expect(createScribeProvider(env, { provider: 'mock' }).id).toBe('mock');
  });
});

describe('createScribeProvider: AI_MODE=vertex_mumbai', () => {
  it('defaults to Vertex asia-south1 generateContent with the model from VERTEX_MODEL_ID', async () => {
    const f = fakeFetch(() => geminiText(JSON.stringify(MOCK_DRAFT)));
    const p = createScribeProvider(VERTEX_ENV, { fetch: f.fetch });
    await p.extractFromAudio?.(SYNTH_AUDIO, 'audio/webm;codecs=opus');
    expect(f.calls[0]?.url).toBe(
      'https://asia-south1-aiplatform.googleapis.com/v1/projects/cos-synthetic-test/locations/asia-south1/publishers/google/models/gemini-3.5-flash-lite:generateContent',
    );
    const body = JSON.parse(String(f.calls[0]?.init?.body)) as {
      contents: { parts: { inlineData?: { mimeType: string } }[] }[];
      generationConfig: {
        responseJsonSchema: {
          properties: { medications: { items: { properties: Record<string, unknown> } } };
        };
      };
    };
    expect(body.contents[0]?.parts[0]?.inlineData?.mimeType).toBe('audio/webm');
    // The quote comes before the values, so the model writes down what it heard first.
    const schema = body.generationConfig.responseJsonSchema.properties.medications.items;
    expect(Object.keys(schema.properties)[0]).toBe('source_quote');
    expect(f.calls[0]?.init?.redirect).toBe('manual');
  });

  it('uses getVertexAccessToken over GCP_ACCESS_TOKEN', async () => {
    const f = fakeFetch(() => geminiText(JSON.stringify(MOCK_DRAFT)));
    const p = createScribeProvider(VERTEX_ENV, {
      fetch: f.fetch,
      getVertexAccessToken: () => Promise.resolve('minted-token'),
    });
    await p.extract({ text: 'DOCTOR: synthetic' });
    expect((f.calls[0]?.init?.headers as Record<string, string>).authorization).toBe(
      'Bearer minted-token',
    );
  });

  it('throws if the dev key is set', () => {
    expect(
      codeOf(() => createScribeProvider({ ...VERTEX_ENV, GEMINI_DEV_SYNTHETIC_API_KEY: 'x' })),
    ).toBe('residency');
  });

  it('throws if the dev adapter is requested', () => {
    expect(codeOf(() => createScribeProvider(VERTEX_ENV, { provider: 'gemini_dev' }))).toBe(
      'residency',
    );
  });

  it('throws if the mock is requested (no fake drafts in production)', () => {
    expect(codeOf(() => createScribeProvider(VERTEX_ENV, { provider: 'mock' }))).toBe('residency');
  });

  it.each(['us-central1', 'europe-west4', 'global', 'asia-south2', 'asia-southeast1'])(
    'refuses Vertex location %s',
    (loc) => {
      expect(codeOf(() => createScribeProvider({ ...VERTEX_ENV, GCP_LOCATION: loc }))).toBe(
        'residency',
      );
    },
  );

  it.each(['gemini-live-2.5-flash-native-audio', 'gemini-2.5-flash-live-preview'])(
    'refuses the retired Live model %s',
    (model) => {
      expect(codeOf(() => createScribeProvider({ ...VERTEX_ENV, VERTEX_MODEL_ID: model }))).toBe(
        'residency',
      );
    },
  );

  it('throws on missing Vertex config', () => {
    expect(() => createScribeProvider({ ...VERTEX_ENV, VERTEX_MODEL_ID: '' })).toThrow(
      /VERTEX_MODEL_ID/,
    );
    expect(() => createScribeProvider({ ...VERTEX_ENV, GCP_PROJECT_ID: '' })).toThrow(
      /GCP_PROJECT_ID/,
    );
  });

  it('builds the Azure centralindia → Bedrock India fallback', async () => {
    const f = fakeFetch((req) =>
      req.url.includes('cognitive.microsoft.com')
        ? json({ text: 'DOCTOR: synthetic' })
        : json({ content: [{ type: 'text', text: JSON.stringify(MOCK_DRAFT) }] }),
    );
    const p = createScribeProvider(
      { ...VERTEX_ENV, ...FALLBACK_ENV },
      { provider: 'azure_bedrock', fetch: f.fetch },
    );
    const draft = await p.extract(await p.transcribe(SYNTH_AUDIO, 'audio/webm'));
    expect(draft.medications).toHaveLength(1);
    expect(f.calls.map((c) => new URL(c.url).hostname)).toEqual([
      'centralindia.api.cognitive.microsoft.com',
      'bedrock-runtime.ap-south-1.amazonaws.com',
    ]);
    expect(f.calls[1]?.url).toContain('/model/in.anthropic.claude-sonnet-5/invoke');
  });

  it.each(['us-east-1', 'eu-west-1', 'ap-southeast-1'])('refuses Bedrock region %s', (region) => {
    const env = { ...VERTEX_ENV, ...FALLBACK_ENV, AWS_REGION: region };
    expect(codeOf(() => createScribeProvider(env, { provider: 'azure_bedrock' }))).toBe(
      'residency',
    );
  });

  it.each([
    'global.anthropic.claude-sonnet-5',
    'apac.anthropic.claude-sonnet-5',
    'us.anthropic.claude-sonnet-5',
    'meta.llama3-70b',
  ])('refuses Bedrock model %s', (model) => {
    const env = { ...VERTEX_ENV, ...FALLBACK_ENV, BEDROCK_MODEL_ID: model };
    expect(codeOf(() => createScribeProvider(env, { provider: 'azure_bedrock' }))).toBe(
      'residency',
    );
  });

  it.each([
    ['https://eastus.api.cognitive.microsoft.com', undefined],
    ['https://myres.openai.azure.com', undefined],
    ['https://myres.openai.azure.com', 'eastus'],
    ['http://centralindia.api.cognitive.microsoft.com', undefined],
    ['https://api.openai.com', undefined],
  ])('refuses Azure endpoint %s (declared region %s)', (endpoint, region) => {
    const env = {
      ...VERTEX_ENV,
      ...FALLBACK_ENV,
      AZURE_OPENAI_ENDPOINT: endpoint,
      ...(region ? { AZURE_OPENAI_REGION: region } : {}),
    };
    expect(codeOf(() => createScribeProvider(env, { provider: 'azure_bedrock' }))).toBe(
      'residency',
    );
  });

  it('accepts an Azure custom subdomain declared centralindia, and allows its host through egress', async () => {
    const env = {
      ...VERTEX_ENV,
      ...FALLBACK_ENV,
      AZURE_OPENAI_ENDPOINT: 'https://cos-india.openai.azure.com/',
      AZURE_OPENAI_REGION: 'centralindia',
    };
    const f = fakeFetch(() => json({ text: 'DOCTOR: synthetic' }));
    const p = createScribeProvider(env, { provider: 'azure_bedrock', fetch: f.fetch });
    await p.transcribe(SYNTH_AUDIO, 'audio/ogg');
    expect(f.calls[0]?.url).toBe(
      'https://cos-india.openai.azure.com/openai/deployments/gpt-4o-transcribe/audio/transcriptions?api-version=2025-03-01-preview',
    );
  });

  it('rejects an unknown provider id', () => {
    expect(() =>
      createScribeProvider(VERTEX_ENV, { provider: 'openai' as unknown as 'vertex' }),
    ).toThrow(/unknown provider/);
  });
});

describe('createScribeProvider: Vertex token from GCP_SA_KEY_JSON', () => {
  it('mints a cloud-platform token through the egress guard and uses it', async () => {
    const pair = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    );
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8))}\n-----END PRIVATE KEY-----\n`;
    const key = JSON.stringify({
      client_email: 'synthetic@cos-synthetic-test.iam.gserviceaccount.com',
      private_key: pem,
    });
    const f = fakeFetch((req) =>
      req.url.startsWith('https://oauth2.googleapis.com/')
        ? json({ access_token: 'sa-minted', expires_in: 3600 })
        : geminiText(JSON.stringify(MOCK_DRAFT)),
    );
    const env = { ...VERTEX_ENV, GCP_ACCESS_TOKEN: '', GCP_SA_KEY_JSON: key };
    await createScribeProvider(env, { fetch: f.fetch }).extract({ text: 'DOCTOR: synthetic' });
    expect(f.calls.map((c) => new URL(c.url).hostname)).toEqual([
      'oauth2.googleapis.com',
      'asia-south1-aiplatform.googleapis.com',
    ]);
    const assertion = new URLSearchParams(String(f.calls[0]?.init?.body)).get('assertion') ?? '';
    const claims = JSON.parse(
      atob((assertion.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/')),
    ) as { scope: string };
    expect(claims.scope).toBe('https://www.googleapis.com/auth/cloud-platform');
    expect((f.calls[1]?.init?.headers as Record<string, string>).authorization).toBe(
      'Bearer sa-minted',
    );
  });

  it('refuses a malformed key without echoing it', () => {
    try {
      createScribeProvider({ ...VERTEX_ENV, GCP_SA_KEY_JSON: '{"private_key":"leak-me"}' });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toMatch(/GCP_SA_KEY_JSON/);
      expect((e as Error).message).not.toContain('leak-me');
    }
  });

  it('fails the call, not construction, when no token source exists', async () => {
    const p = createScribeProvider(
      { ...VERTEX_ENV, GCP_ACCESS_TOKEN: '' },
      { fetch: fakeFetch(() => json({})).fetch },
    );
    await expect(p.extract({ text: 'a' })).rejects.toThrow(/GCP_SA_KEY_JSON or GCP_ACCESS_TOKEN/);
  });
});
