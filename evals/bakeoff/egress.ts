/**
 * India-only AI egress guard (AGENTS A1.4, D-011).
 * Blocks all non-India production endpoints and retired Gemini Live audio models.
 */

const ALLOWED_VERTEX_HOSTS = new Set(['asia-south1-aiplatform.googleapis.com']);
const ALLOWED_BEDROCK_HOSTS = new Set([
  'bedrock-runtime.ap-south-1.amazonaws.com',
  'bedrock-runtime.ap-south-2.amazonaws.com',
]);
const ALLOWED_AZURE_REGIONS = new Set(['centralindia']);

const BLOCKED_NON_INDIA_HOSTS = new Set([
  'api.openai.com',
  'api.anthropic.com',
  'api.elevenlabs.io',
  'generativelanguage.googleapis.com',
]);

const RETIRED_MODELS = new Set(['gemini-live-2.5-flash-native-audio']);

export function assertIndiaEndpoint(
  rawUrl: string,
  options?: { azureRegion?: string },
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('egress: invalid endpoint URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(`egress: HTTPS required, got ${parsed.protocol}`);
  }

  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_NON_INDIA_HOSTS.has(host)) {
    throw new Error(`egress: non-India endpoint blocked (${host})`);
  }

  if (ALLOWED_VERTEX_HOSTS.has(host)) {
    return parsed;
  }

  if (ALLOWED_BEDROCK_HOSTS.has(host)) {
    return parsed;
  }

  if (host.endsWith('.openai.azure.com')) {
    const region = options?.azureRegion?.toLowerCase() ?? '';
    if (!ALLOWED_AZURE_REGIONS.has(region)) {
      throw new Error(
        `egress: Azure OpenAI requires AZURE_OPENAI_REGION=centralindia (got "${region || 'unset'}")`,
      );
    }
    return parsed;
  }

  throw new Error(`egress: host not on India-only allowlist (${host})`);
}

export function assertSupportedVertexModel(modelId: string): string {
  const trimmed = modelId.trim();
  if (!trimmed) {
    throw new Error('vertex: model id must not be empty');
  }
  if (RETIRED_MODELS.has(trimmed)) {
    throw new Error(
      `vertex: retired model "${trimmed}" is forbidden (D-011); use standard multimodal gemini-2.5-flash`,
    );
  }
  return trimmed;
}
