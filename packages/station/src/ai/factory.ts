import type { RxDraft } from '@clinic-os/schemas';
import { createEgressFetch, egressAllowHostsFromEnv } from '../egress';
import { parseServiceAccountKey, serviceAccountTokenProvider } from '../storage/gcs-auth';
import { AzureTranscriber, AZURE_DEFAULT_API_VERSION } from './adapters/azure';
import { BedrockExtractor } from './adapters/bedrock';
import { CombinedProvider } from './adapters/combined';
import { GeminiDevProvider } from './adapters/gemini-dev';
import { MockProvider } from './adapters/mock';
import { VertexProvider } from './adapters/vertex';
import { AiError } from './errors';
import { parseAiEnv, type AiEnv, type AiMode } from './mode';
import { VERTEX_LOCATION } from './region';
import {
  PROVIDER_IDS,
  type FetchLike,
  type ModelUsage,
  type ProviderId,
  type ScribeProvider,
  type Transcript,
} from './types';

/*
 * The only way to get an AI provider (D-027, CLAUDE.md). Which providers each mode allows:
 *   mock           mock only (no network)
 *   dev_synthetic  gemini_dev (default), vertex, azure_bedrock, mock: synthetic data only
 *   vertex_mumbai  vertex (default), azure_bedrock. gemini_dev and mock throw.
 * Every network provider gets a fetch wrapped by the egress guard for the mode.
 */

const ALLOWED: Record<AiMode, readonly ProviderId[]> = {
  mock: ['mock'],
  dev_synthetic: ['gemini_dev', 'vertex', 'azure_bedrock', 'mock'],
  vertex_mumbai: ['vertex', 'azure_bedrock'],
};

const DEFAULT_PROVIDER: Record<AiMode, ProviderId> = {
  mock: 'mock',
  dev_synthetic: 'gemini_dev',
  vertex_mumbai: 'vertex',
};

export interface CreateScribeProviderOptions {
  /** Which provider; defaults per mode (see above). */
  provider?: ProviderId;
  /** Base fetch (tests inject a fake). It is always wrapped by the egress guard. */
  fetch?: FetchLike;
  /**
   * Vertex OAuth token source. Without it: GCP_SA_KEY_JSON (service-account JWT grant), else
   * GCP_ACCESS_TOKEN (a short-lived gcloud token, manual runs only).
   */
  getVertexAccessToken?: () => Promise<string>;
  /** Extra hosts for the vertex_mumbai egress allowlist. */
  allowHosts?: readonly string[];
  /** Called with the token counts of each Google call (the evals use it to work out cost). */
  onUsage?: (usage: ModelUsage) => void;
  /** Waits between retries of a busy model (tests make it instant). */
  sleep?: (ms: number) => Promise<void>;
  /** Mock provider output. */
  mock?: { transcript?: Transcript; draft?: RxDraft };
}

const val = (env: AiEnv, key: string): string => (env[key] ?? '').trim();

function required(env: AiEnv, key: string): string {
  const v = val(env, key);
  if (v === '') throw new AiError('config', `${key} is not set`);
  return v;
}

export const CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

/**
 * Vertex token source from env: a service-account key (GCP_SA_KEY_JSON, minted via the T-015
 * Web Crypto JWT grant through the egress guard) or, for manual runs, a short-lived
 * GCP_ACCESS_TOKEN from `gcloud auth print-access-token`.
 */
function vertexTokenFromEnv(env: AiEnv, fetch: FetchLike): () => Promise<string> {
  const saJson = val(env, 'GCP_SA_KEY_JSON');
  if (saJson) {
    let key: ReturnType<typeof parseServiceAccountKey>;
    try {
      key = parseServiceAccountKey(saJson);
    } catch {
      throw new AiError('config', 'GCP_SA_KEY_JSON is not a valid service-account key');
    }
    const provider = serviceAccountTokenProvider(key, {
      scope: CLOUD_PLATFORM_SCOPE,
      fetch: (input, init) => fetch(input, init),
    });
    return () => provider.getToken();
  }
  const staticToken = val(env, 'GCP_ACCESS_TOKEN');
  if (staticToken) return () => Promise.resolve(staticToken);
  return () =>
    Promise.reject(new AiError('config', 'vertex: set GCP_SA_KEY_JSON or GCP_ACCESS_TOKEN'));
}

export function createScribeProvider(
  env: AiEnv,
  options: CreateScribeProviderOptions = {},
): ScribeProvider {
  const { mode } = parseAiEnv(env);
  const provider = options.provider ?? DEFAULT_PROVIDER[mode];
  if (!(PROVIDER_IDS as readonly string[]).includes(provider)) {
    throw new AiError('config', `unknown provider (use ${PROVIDER_IDS.join(' | ')})`);
  }
  if (!ALLOWED[mode].includes(provider)) {
    const code = mode === 'vertex_mumbai' ? 'residency' : 'config';
    throw new AiError(code, `provider ${provider} is not allowed when AI_MODE=${mode}`);
  }

  const egressFetch = createEgressFetch(
    { mode, allowHosts: [...egressAllowHostsFromEnv(env), ...(options.allowHosts ?? [])] },
    options.fetch,
  );

  switch (provider) {
    case 'mock':
      return new MockProvider(options.mock ?? {});

    case 'gemini_dev':
      // ALLOWED already limits this to dev_synthetic; parseAiEnv blocks the key in production.
      return new GeminiDevProvider({
        apiKey: required(env, 'GEMINI_DEV_SYNTHETIC_API_KEY'),
        model: required(env, 'VERTEX_MODEL_ID'),
        fetch: egressFetch,
        onUsage: options.onUsage,
        sleep: options.sleep,
      });

    case 'vertex': {
      const getAccessToken = options.getVertexAccessToken ?? vertexTokenFromEnv(env, egressFetch);
      return new VertexProvider({
        projectId: required(env, 'GCP_PROJECT_ID'),
        location: val(env, 'GCP_LOCATION') || VERTEX_LOCATION,
        model: required(env, 'VERTEX_MODEL_ID'),
        getAccessToken,
        fetch: egressFetch,
        onUsage: options.onUsage,
        sleep: options.sleep,
      });
    }

    case 'azure_bedrock': {
      const transcriber = new AzureTranscriber({
        endpoint: required(env, 'AZURE_OPENAI_ENDPOINT'),
        region: val(env, 'AZURE_OPENAI_REGION') || undefined,
        apiKey: required(env, 'AZURE_OPENAI_KEY'),
        deployment: required(env, 'AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT'),
        apiVersion: val(env, 'AZURE_OPENAI_API_VERSION') || AZURE_DEFAULT_API_VERSION,
        fetch: egressFetch,
      });
      const sessionToken = val(env, 'AWS_SESSION_TOKEN');
      const extractor = new BedrockExtractor({
        region: required(env, 'AWS_REGION'),
        modelId: required(env, 'BEDROCK_MODEL_ID'),
        credentials: {
          accessKeyId: required(env, 'AWS_ACCESS_KEY_ID'),
          secretAccessKey: required(env, 'AWS_SECRET_ACCESS_KEY'),
          ...(sessionToken ? { sessionToken } : {}),
        },
        fetch: egressFetch,
      });
      return new CombinedProvider(transcriber, extractor);
    }
  }
}
