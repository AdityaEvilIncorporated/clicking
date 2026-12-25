import { createEgressFetch } from '../egress';
import {
  parseServiceAccountKey,
  serviceAccountTokenProvider,
  type ServiceAccountKey,
} from '../storage/gcs-auth';
import { GenerateContentProvider, type Sleep } from './adapters/gemini-common';
import { AiError } from './errors';
import { CLOUD_PLATFORM_SCOPE } from './factory';
import { GOOGLE_CLINIC_MODE, type AiEnv } from './mode';
import { geminiListPrice } from './pricing';
import { assertVertexModel } from './region';
import type { FetchLike, ModelUsage } from './types';

/*
 * Paid Google Cloud for one or two consenting clinics (T-095, D-033). Google may handle the sound
 * outside India, so this stands apart from AI_MODE and its India-only rules, which stay as they are.
 *
 * Its settings have their own names. The usual ones (GCP_SA_KEY_JSON, VERTEX_MODEL_ID) also switch
 * file storage and other clinics' AI, so saving them would change more than this.
 */

export interface GoogleClinicConfig {
  projectId: string;
  model: string;
  serviceAccountJson: string;
}

const val = (env: AiEnv, key: string): string => (env[key] ?? '').trim();

/**
 * The settings, or an AiError that names what is wrong (never a value). The free AI Studio key may
 * not even be present: its terms let Google use what it is sent.
 */
export function readGoogleClinicConfig(env: AiEnv): GoogleClinicConfig {
  if (val(env, 'GEMINI_DEV_SYNTHETIC_API_KEY') !== '') {
    throw new AiError(
      'residency',
      'GEMINI_DEV_SYNTHETIC_API_KEY is set; remove it before a clinic uses paid Google',
    );
  }
  const projectId = val(env, 'GOOGLE_SCRIBE_PROJECT_ID');
  if (!/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(projectId)) {
    throw new AiError('config', 'GOOGLE_SCRIBE_PROJECT_ID is missing or malformed');
  }
  const model = val(env, 'GOOGLE_SCRIBE_MODEL_ID');
  if (model === '') throw new AiError('config', 'GOOGLE_SCRIBE_MODEL_ID is not set');
  assertVertexModel(model);
  // Without a price nobody can keep a monthly limit.
  if (!geminiListPrice(model)) {
    throw new AiError('config', 'GOOGLE_SCRIBE_MODEL_ID has no price in ai/pricing.ts');
  }
  const serviceAccountJson = val(env, 'GOOGLE_SCRIBE_SA_KEY_JSON');
  parseKey(serviceAccountJson);
  return { projectId, model, serviceAccountJson };
}

function parseKey(json: string): ServiceAccountKey {
  if (json === '') throw new AiError('config', 'GOOGLE_SCRIBE_SA_KEY_JSON is not set');
  try {
    return parseServiceAccountKey(json);
  } catch {
    throw new AiError('config', 'GOOGLE_SCRIBE_SA_KEY_JSON is not a valid service-account key');
  }
}

export interface GoogleClinicOptions {
  /** Base fetch (tests inject a fake). It is always wrapped by the egress guard. */
  fetch?: FetchLike;
  /** Access token source; tests only. Default: the service account in the settings. */
  getAccessToken?: () => Promise<string>;
  onUsage?: (usage: ModelUsage) => void;
  sleep?: Sleep;
}

class GoogleClinicProvider extends GenerateContentProvider {
  readonly id: string;
  protected readonly fetchImpl: FetchLike;
  protected readonly onUsage: ((usage: ModelUsage) => void) | undefined;
  private readonly url: string;
  private readonly getAccessToken: () => Promise<string>;

  constructor(cfg: GoogleClinicConfig, options: GoogleClinicOptions) {
    super(options.sleep);
    this.id = `vertex:${cfg.model}`;
    this.url =
      `https://aiplatform.googleapis.com/v1/projects/${cfg.projectId}` +
      `/locations/global/publishers/google/models/${cfg.model}:generateContent`;
    const fetch = createEgressFetch(
      { mode: GOOGLE_CLINIC_MODE, googleUrl: this.url },
      options.fetch,
    );
    this.fetchImpl = fetch;
    this.onUsage = options.onUsage;
    if (options.getAccessToken) {
      this.getAccessToken = options.getAccessToken;
    } else {
      const token = serviceAccountTokenProvider(parseKey(cfg.serviceAccountJson), {
        scope: CLOUD_PLATFORM_SCOPE,
        fetch: (input, init) => fetch(input, init),
      });
      this.getAccessToken = () => token.getToken();
    }
  }

  protected async endpoint(): Promise<{ url: string; headers: Record<string, string> }> {
    const token = await this.getAccessToken();
    return { url: this.url, headers: { authorization: `Bearer ${token}` } };
  }
}

/**
 * The provider itself. It does not know the clinic: the API asks the database before every call
 * (apps/api/src/scribe/google.ts), and nothing else may use this for a patient's sound.
 */
export function createGoogleClinicProvider(
  env: AiEnv,
  options: GoogleClinicOptions = {},
): GenerateContentProvider {
  return new GoogleClinicProvider(readGoogleClinicConfig(env), options);
}
