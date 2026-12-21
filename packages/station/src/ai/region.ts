import { AiError } from './errors';

/*
 * Region guards (D-027, AGENTS A1.4). Every network adapter checks its target here before
 * any request is built. They apply in every network mode (stricter than the task's minimum:
 * nothing in dev needs a non-India region).
 */

export const VERTEX_LOCATION = 'asia-south1';
export const AZURE_INDIA_REGION = 'centralindia';
export const BEDROCK_INDIA_REGIONS = ['ap-south-1', 'ap-south-2'] as const;
export type BedrockIndiaRegion = (typeof BEDROCK_INDIA_REGIONS)[number];

export function assertVertexLocation(location: string): typeof VERTEX_LOCATION {
  if (location !== VERTEX_LOCATION) {
    throw new AiError('residency', `Vertex location must be ${VERTEX_LOCATION}`);
  }
  return VERTEX_LOCATION;
}

/** The retired native-audio Live endpoint and live models are forbidden (D-011, D-027). */
export function assertVertexModel(model: string): string {
  const m = model.trim();
  if (m === '') throw new AiError('config', 'VERTEX_MODEL_ID is not set');
  if (!/^[a-z0-9][a-z0-9.\-@]*$/i.test(m))
    throw new AiError('config', 'VERTEX_MODEL_ID is malformed');
  if (/live|native-audio/i.test(m)) {
    throw new AiError(
      'residency',
      'Live / native-audio models are forbidden; use generateContent (D-027)',
    );
  }
  return m;
}

export function assertBedrockRegion(region: string): BedrockIndiaRegion {
  if (!(BEDROCK_INDIA_REGIONS as readonly string[]).includes(region)) {
    throw new AiError('residency', `Bedrock region must be ${BEDROCK_INDIA_REGIONS.join(' or ')}`);
  }
  return region as BedrockIndiaRegion;
}

/**
 * Bedrock model: the India geographic inference profile (`in.anthropic.claude-*`, routes only
 * between ap-south-1 and ap-south-2) or an in-region model id (`anthropic.claude-*`).
 * `global.`, `apac.`, `us.`, `eu.` profiles route outside India and are refused.
 */
export function assertBedrockModel(modelId: string): string {
  const m = modelId.trim();
  if (m === '') throw new AiError('config', 'BEDROCK_MODEL_ID is not set');
  if (!/^(in\.)?anthropic\.claude-[a-z0-9.\-:]+$/i.test(m)) {
    throw new AiError(
      'residency',
      'BEDROCK_MODEL_ID must be an in.anthropic.claude-* (India) profile',
    );
  }
  return m;
}

/**
 * Azure OpenAI endpoint. The regional host `centralindia.api.cognitive.microsoft.com` proves
 * its region. A custom subdomain (`<name>.openai.azure.com`, `<name>.cognitiveservices.azure.com`)
 * does not, so the owner must declare AZURE_OPENAI_REGION=centralindia for the resource.
 * Returns the normalised origin (no trailing slash).
 */
export function assertAzureEndpoint(endpoint: string, declaredRegion: string | undefined): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new AiError('config', 'AZURE_OPENAI_ENDPOINT is not a URL');
  }
  if (url.protocol !== 'https:')
    throw new AiError('residency', 'AZURE_OPENAI_ENDPOINT must be https');
  const host = url.hostname.toLowerCase();
  if (host === `${AZURE_INDIA_REGION}.api.cognitive.microsoft.com`) return url.origin;
  const custom =
    host.endsWith('.openai.azure.com') || host.endsWith('.cognitiveservices.azure.com');
  if (!custom) throw new AiError('residency', 'AZURE_OPENAI_ENDPOINT is not an Azure OpenAI host');
  if ((declaredRegion ?? '').trim().toLowerCase() !== AZURE_INDIA_REGION) {
    throw new AiError(
      'residency',
      `Azure OpenAI resource must be in ${AZURE_INDIA_REGION} (set AZURE_OPENAI_REGION)`,
    );
  }
  return url.origin;
}
